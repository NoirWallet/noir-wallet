import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import type { TxLookup } from '@/lib/zcash-node-rpc'

const MAXIMUM_RESPONSE_BYTES = 1024 * 1024
const SERVICE_PATH = 'cash.z.wallet.sdk.rpc.CompactTxStreamer'
const GRPC_NOT_FOUND = 5

type ProtobufField = readonly [field: number, value: number | Uint8Array]

export interface LightdInfo {
  readonly chainName: string
  readonly consensusBranchId?: string
  readonly blockHeight?: number
}

class LightwalletdStatusError extends Error {
  constructor(readonly status: number) {
    super('Lightwalletd request was rejected')
    this.name = 'LightwalletdStatusError'
  }
}

function parseBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid Zcash lightwalletd URL')
  }
  const localDevelopmentHost =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && localDevelopmentHost)) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0
  ) {
    throw new Error('Zcash lightwalletd URL must be a credential-free HTTPS endpoint')
  }
  return url.toString().replace(/\/+$/, '')
}

function readVarint(
  bytes: Uint8Array,
  start: number
): { readonly value: number; readonly next: number } {
  let value = 0
  let shift = 0
  // A uint64 spans ten bytes; callers reject values outside the safe integer range.
  for (let offset = start; offset < bytes.length && offset < start + 10; offset += 1) {
    const byte = bytes[offset]
    value += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return Object.freeze({ value, next: offset + 1 })
    shift += 7
  }
  throw new Error('Invalid lightwalletd protobuf varint')
}

function writeVarint(value: number): number[] {
  const bytes: number[] = []
  let rest = value
  do {
    const byte = rest % 128
    rest = Math.floor(rest / 128)
    bytes.push(rest > 0 ? byte | 0x80 : byte)
  } while (rest > 0)
  return bytes
}

function readFields(message: Uint8Array): ProtobufField[] {
  const fields: ProtobufField[] = []
  let offset = 0
  while (offset < message.length) {
    const tag = readVarint(message, offset)
    offset = tag.next
    const field = Math.floor(tag.value / 8)
    const wireType = tag.value % 8
    if (wireType === 0) {
      const varint = readVarint(message, offset)
      fields.push([field, varint.value])
      offset = varint.next
      continue
    }
    if (wireType === 1) {
      offset += 8
      continue
    }
    if (wireType === 5) {
      offset += 4
      continue
    }
    if (wireType !== 2) throw new Error('Unsupported lightwalletd protobuf field')
    const length = readVarint(message, offset)
    const end = length.next + length.value
    if (end > message.length) throw new Error('Truncated lightwalletd protobuf field')
    fields.push([field, message.subarray(length.next, end)])
    offset = end
  }
  return fields
}

function readNumber(fields: readonly ProtobufField[], field: number): number | undefined {
  const value = fields.find(entry => entry[0] === field)?.[1]
  return typeof value === 'number' ? value : undefined
}

function readBytes(fields: readonly ProtobufField[], field: number): Uint8Array | undefined {
  const value = fields.find(entry => entry[0] === field)?.[1]
  return value instanceof Uint8Array ? value : undefined
}

function readText(fields: readonly ProtobufField[], field: number): string | undefined {
  const value = readBytes(fields, field)
  return value && new TextDecoder('utf-8', { fatal: true }).decode(value)
}

function readGrpcStatus(text: string | null): number | null {
  const match = text === null ? null : /(?:^|\n)grpc-status:\s*(\d+)/i.exec(text)
  return match ? Number(match[1]) : null
}

function readGrpcWebMessage(body: Uint8Array, headerStatus: string | null): Uint8Array {
  let message: Uint8Array | null = null
  let status = headerStatus === null ? null : readGrpcStatus(`grpc-status:${headerStatus}`)
  let offset = 0
  while (offset + 5 <= body.length) {
    const flags = body[offset]
    const length = new DataView(body.buffer, body.byteOffset + offset + 1, 4).getUint32(0)
    const start = offset + 5
    const end = start + length
    if (end > body.length) throw new Error('Truncated lightwalletd gRPC-Web frame')
    const frame = body.subarray(start, end)
    if ((flags & 0x80) !== 0) {
      status = readGrpcStatus(new TextDecoder().decode(frame)) ?? status
    } else {
      if (flags !== 0) throw new Error('Unsupported lightwalletd gRPC-Web frame')
      message ??= frame
    }
    offset = end
  }
  if (status !== null && status !== 0) throw new LightwalletdStatusError(status)
  if (!message) throw new Error('Lightwalletd response has no gRPC-Web data frame')
  return message
}

async function readBoundedBody(response: Response): Promise<Uint8Array> {
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null && Number(contentLength) > MAXIMUM_RESPONSE_BYTES) {
    throw new Error('Lightwalletd response exceeds the allowed size')
  }
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAXIMUM_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error('Lightwalletd response exceeds the allowed size')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const result = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

async function callLightwalletd(
  baseUrl: string,
  method: string,
  request: readonly number[],
  signal?: AbortSignal
): Promise<ProtobufField[]> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const timeout = setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS)
  try {
    const body = new Uint8Array(5 + request.length)
    new DataView(body.buffer).setUint32(1, request.length)
    body.set(request, 5)
    const response = await fetch(`${parseBaseUrl(baseUrl)}/${SERVICE_PATH}/${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/grpc-web+proto',
        'x-grpc-web': '1'
      },
      body,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    })
    if (!response.ok) throw new Error('Lightwalletd endpoint is unavailable')
    if (!response.headers.get('content-type')?.startsWith('application/grpc-web')) {
      throw new Error('Lightwalletd endpoint returned an invalid content type')
    }
    return readFields(
      readGrpcWebMessage(await readBoundedBody(response), response.headers.get('grpc-status'))
    )
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onAbort)
  }
}

export async function getLightdInfo(baseUrl: string, signal?: AbortSignal): Promise<LightdInfo> {
  const fields = await callLightwalletd(baseUrl, 'GetLightdInfo', [], signal)
  const chainName = readText(fields, 4)
  if (chainName === undefined) throw new Error('Lightwalletd response has no chain identity')
  if (chainName.length === 0 || chainName.length > 32)
    throw new Error('Invalid lightwalletd chain name')
  return {
    chainName,
    consensusBranchId: readText(fields, 6),
    blockHeight: readNumber(fields, 7)
  }
}

/** Returns the header time of the compact block the server holds at `height`. */
export async function getLightwalletdBlockTime(
  baseUrl: string,
  height: number,
  signal?: AbortSignal
): Promise<number> {
  const fields = await callLightwalletd(baseUrl, 'GetBlock', [0x08, ...writeVarint(height)], signal)
  const time = readNumber(fields, 5)
  if (readNumber(fields, 2) !== height || time === undefined)
    throw new Error('Lightwalletd returned a different block')
  return time
}

/** Returns the displayed txid of the first transaction in the compact block at `height`. */
export async function getLightwalletdBlockTransactionId(
  baseUrl: string,
  height: number,
  signal?: AbortSignal
): Promise<string | null> {
  const fields = await callLightwalletd(baseUrl, 'GetBlock', [0x08, ...writeVarint(height)], signal)
  if (readNumber(fields, 2) !== height) throw new Error('Lightwalletd returned a different block')
  const transaction = readBytes(fields, 7)
  const hash = transaction && readBytes(readFields(transaction), 2)
  if (!hash) return null
  if (hash.length !== 32) throw new Error('Invalid lightwalletd transaction hash')
  // Compact transactions carry the hash in protocol order, the reverse of the displayed txid.
  return [...hash]
    .reverse()
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** Classifies a transaction by the mined height its sync server reports for the txid. */
export async function lookupLightwalletdTransaction(
  baseUrl: string,
  txid: string,
  signal?: AbortSignal
): Promise<TxLookup> {
  if (!/^[0-9a-fA-F]{64}$/.test(txid)) return { status: 'error' }
  // The filter carries the hash in protocol order, the reverse of the displayed txid.
  const hash = (txid.match(/../g) ?? []).map(byte => Number.parseInt(byte, 16)).reverse()
  try {
    const transaction = await callLightwalletd(
      baseUrl,
      'GetTransaction',
      [0x1a, hash.length, ...hash],
      signal
    )
    const height = readNumber(transaction, 2) ?? 0
    if (height === 0) return { status: 'mempool' }
    const tip = (await getLightdInfo(baseUrl, signal)).blockHeight
    const confirmations = tip === undefined ? NaN : tip - height + 1
    return Number.isSafeInteger(confirmations) && confirmations > 0
      ? { status: 'confirmed', confirmations }
      : { status: 'error' }
  } catch (error) {
    return error instanceof LightwalletdStatusError && error.status === GRPC_NOT_FOUND
      ? { status: 'notfound' }
      : { status: 'error' }
  }
}
