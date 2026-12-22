import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { isValidMarginalFeeZats } from '@/config/fee'
import { MAX_GRPC_WEB_RESPONSE_BYTES, RPC_PROBE_TIMEOUT_MS } from '@/config/rpc-endpoints'
import { getFullZcashRecoveryBirthdayHeight } from '@/core/wallet/birthday-height'
import { hexToBytes } from '@/lib/bytes'
import { DedupPromise, waitForDelayOrAbort } from '@/lib/async-utils'
import { FetchError, FetchResponseTooLargeError, type RequestPurpose } from '@/lib/fetch'
import type { Network } from '@/types'
import { GrpcError, grpcStream, grpcUnary } from './grpc-web'

const SERVICE = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/'
export const TRANSPARENT_HISTORY_RPC = SERVICE + 'GetTaddressTxids'
export const MAX_TRANSACTION_BYTES = 2 * 1024 * 1024

function endpoint(base: string, method: string) {
  return base.replace(/\/+$/, '') + SERVICE + method
}

interface ReadOptions {
  fetcher?: typeof fetch
  signal?: AbortSignal
  purpose?: RequestPurpose
}

interface RequestOptions extends ReadOptions {
  timeoutMs?: number
  maxBytes?: number
}

function unary(base: string, method: string, options: RequestOptions, payload?: Uint8Array) {
  return grpcUnary(endpoint(base, method), payload, {
    fetcher: options.fetcher,
    purpose: options.purpose,
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? RPC_PROBE_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? MAX_GRPC_WEB_RESPONSE_BYTES,
    label: method,
    requireTrailer: method !== 'GetLightdInfo'
  })
}

function readFields(message: Uint8Array, ...wanted: number[]) {
  const fields: (number | Uint8Array | undefined)[] = []
  let offset = 0
  function varint() {
    let value = 0
    for (let shift = 0; shift < 70 && offset < message.length; shift += 7) {
      const byte = message[offset++]
      if (shift === 63 && byte > 1) break
      value += (byte & 0x7f) * 2 ** shift
      if (byte < 128) return value
    }
    throw new Error('Invalid protobuf varint')
  }
  while (offset < message.length) {
    const tag = varint()
    if (tag < 8 || tag > 0xffffffff) throw new Error('Invalid protobuf field')
    const field = tag >>> 3
    const wire = tag & 7
    let value: number | Uint8Array | undefined
    if (wire === 0) value = varint()
    else if (wire === 2) {
      const length = varint()
      value = message.subarray(offset, offset + length)
      offset += length
    } else if (wire === 1 || wire === 5) offset += wire === 1 ? 8 : 4
    else throw new Error('Unsupported protobuf wire type')
    if (offset > message.length) throw new Error('Truncated protobuf field')
    const index = wanted.indexOf(field)
    if (index < 0) continue
    if (value === undefined || fields[index] !== undefined)
      throw new Error('Invalid or duplicate protobuf field')
    fields[index] = value
  }
  return fields
}

function uint32(value: unknown) {
  if (typeof value !== 'number' || value > 0xffffffff) throw new Error('Invalid uint32 field')
  return value
}

function rawTransaction(message: Uint8Array) {
  const [data, height] = readFields(message, 1, 2)
  if (!(data instanceof Uint8Array) || !data.length)
    throw new Error('Invalid Zcash transaction data')
  return { data, height: uint32(height ?? 0) }
}

async function getTransaction(base: string, txid: string, options: RequestOptions) {
  if (!/^[0-9a-f]{64}$/i.test(txid)) throw new Error('Invalid Zcash transaction ID')
  const request = Uint8Array.from([0x1a, 32, ...hexToBytes(txid).reverse()])
  try {
    return rawTransaction(await unary(base, 'GetTransaction', options, request))
  } catch (error) {
    if (error instanceof GrpcError && error.status === '5') return null
    throw error
  }
}

async function getLightdChainName(base: string, options: RequestOptions) {
  const [value] = readFields(await unary(base, 'GetLightdInfo', options), 4)
  if (!(value instanceof Uint8Array) || !value.length || value.length > 32)
    throw new Error('Invalid lightwalletd chain name')
  const name = new TextDecoder('utf-8', { fatal: true }).decode(value)
  if (!name) throw new Error('Lightwalletd response has no chain identity')
  return name
}

let recentTip: { network: Network; base: string; height: number; observedAt: number } | undefined
let tipRequest:
  | { network: Network; base: string; options: ReadOptions; read: DedupPromise<number> }
  | undefined

async function fetchBlockHeight(base: string, options: RequestOptions) {
  const message = await unary(base, 'GetLatestBlock', options)
  const [height] = readFields(message, 1)
  if (!height) throw new Error('RPC endpoint did not report its latest block height')
  return uint32(height)
}

function getLatestBlockHeight(network: Network, base: string, options: ReadOptions, maxAgeMs = 0) {
  options.signal?.throwIfAborted()
  if (options.fetcher) return fetchBlockHeight(base, options)
  if (recentTip?.network === network && recentTip.base === base) {
    const age = Date.now() - recentTip.observedAt
    if (age >= 0 && age < maxAgeMs) return Promise.resolve(recentTip.height)
  }
  if (
    !tipRequest ||
    tipRequest.network !== network ||
    tipRequest.base !== base ||
    tipRequest.options.signal !== options.signal ||
    tipRequest.options.purpose !== options.purpose
  ) {
    tipRequest = { network, base, options, read: new DedupPromise<number>() }
  }
  const request = tipRequest
  return request.read
    .run(
      () => fetchBlockHeight(base, options),
      height => {
        if (tipRequest === request) recentTip = { network, base, height, observedAt: Date.now() }
      }
    )
    .finally(() => {
      if (tipRequest === request) tipRequest = undefined
    })
}

function encodeBlockId(height: number) {
  if (!Number.isSafeInteger(height) || height <= 0 || height > 0xffffffff)
    throw new Error('Invalid block height')
  const blockId = [0x08]
  let remaining = height
  do {
    const byte = remaining & 127
    remaining >>>= 7
    blockId.push(remaining ? byte | 128 : byte)
  } while (remaining)
  return Uint8Array.from(blockId)
}

function readBlockTime(message: Uint8Array, height: number) {
  const [actualHeight, time] = readFields(message, 2, 5)
  if (actualHeight !== height) throw new Error('RPC endpoint returned the wrong block height')
  if (!time) throw new Error('RPC endpoint returned an invalid block time')
  return uint32(time)
}

async function getBlockTime(base: string, height: number, options: RequestOptions) {
  return readBlockTime(await unary(base, 'GetBlock', options, encodeBlockId(height)), height)
}

async function getBlockTimes(
  base: string,
  start: number,
  endExclusive: number,
  options: ReadOptions
) {
  const count = endExclusive - start
  if (!Number.isSafeInteger(endExclusive) || endExclusive > 0xffffffff || count <= 0 || count > 12)
    throw new Error('Invalid block time range')
  if (count === 1) return [await getBlockTime(base, start, options)]
  const first = encodeBlockId(start)
  const last = encodeBlockId(endExclusive - 1)
  const range = Uint8Array.from([0x0a, first.length, ...first, 0x12, last.length, ...last])
  try {
    const frames = grpcStream(endpoint(base, 'GetBlockRange'), range, {
      ...options,
      signal: options.signal ?? AbortSignal.timeout(RPC_PROBE_TIMEOUT_MS),
      timeoutMs: RPC_PROBE_TIMEOUT_MS,
      idleMs: RPC_PROBE_TIMEOUT_MS,
      maxBytes: MAX_GRPC_WEB_RESPONSE_BYTES
    })
    const times: number[] = []
    for await (const message of frames) {
      if (times.length >= count) throw new Error('Unexpected block time range')
      times.push(readBlockTime(message, start + times.length))
    }
    if (times.length !== count) throw new Error('Incomplete block time range')
    return times
  } catch {
    options.signal?.throwIfAborted()
    return Promise.all(
      Array.from({ length: count }, (_, offset) => getBlockTime(base, start + offset, options))
    )
  }
}

interface AttestZcashLightwalletdEndpointInput extends Readonly<ReadOptions> {
  readonly network: Network
  readonly baseUrl: string
  readonly timeoutMs?: number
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

export async function attestZcashLightwalletdEndpoint(
  input: AttestZcashLightwalletdEndpointInput
): Promise<void> {
  if (input.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  try {
    const chainName = await getLightdChainName(parseBaseUrl(input.baseUrl), {
      fetcher: input.fetcher,
      signal: input.signal,
      timeoutMs: input.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    })
    const expected = input.network === 'mainnet' ? 'main' : 'test'
    if (chainName !== expected) throw new Error('Lightwalletd endpoint network does not match')
  } catch (error) {
    if (error instanceof FetchResponseTooLargeError) {
      throw new Error('Lightwalletd response exceeds the allowed size')
    }
    throw error
  }
}

export async function probeZeroIndexerEndpoint(baseUrl: string): Promise<number> {
  const started = performance.now()
  const result = await getTransaction(baseUrl, '0'.repeat(64), {
    purpose: 'metadata',
    timeoutMs: 3000,
    maxBytes: 4096
  })
  if (result !== null) throw new Error('ZeroIndexer transaction lookup is unavailable')
  return Math.max(0, Math.round(performance.now() - started))
}

export interface LightwalletdPool {
  id: Network
  rpcUrl: string
  lightwalletdFallbackUrls?: readonly string[]
}

function lightwalletdNodes(network: Network, urls: readonly string[]) {
  const normalized = urls.map(url => url.replace(/\/+$/, ''))
  const unique = new Set(normalized.filter(Boolean))
  return Array.from(unique, baseUrl => async ({ signal, fetcher }: ReadOptions) => {
    const primary = baseUrl === normalized[0]
    signal?.throwIfAborted()
    if (!primary) {
      await attestZcashLightwalletdEndpoint({
        network,
        baseUrl,
        signal,
        fetcher,
        timeoutMs: RPC_PROBE_TIMEOUT_MS
      })
      signal?.throwIfAborted()
    }
    return { baseUrl, primary }
  })
}

export function lightwalletd(pool: LightwalletdPool, options: ReadOptions = {}) {
  const urls = [pool.rpcUrl, ...(pool.lightwalletdFallbackUrls ?? [])]
  const nodes = lightwalletdNodes(pool.id, urls)

  async function read<T>(
    operation: (url: string, request: ReadOptions, primary: boolean) => Promise<T>,
    request = options
  ): Promise<T> {
    let lastError: unknown
    for (const connect of nodes) {
      try {
        const { baseUrl, primary } = await connect(request)
        return await operation(baseUrl, request, primary)
      } catch (error) {
        request.signal?.throwIfAborted()
        if (!FetchError.canRetry(error)) throw error
        lastError = error
      }
    }
    throw lastError ?? new Error('No lightwalletd endpoint configured')
  }

  return {
    getLatestBlockHeight: (maxAgeMs = 0) =>
      read((url, request) => getLatestBlockHeight(pool.id, url, request, maxAgeMs)),
    getBlockTime: (height: number) => read((url, request) => getBlockTime(url, height, request)),
    getBlockTimes: (start: number, endExclusive: number) =>
      read((url, request) => getBlockTimes(url, start, endExclusive, request)),
    getStandardMarginalFee: () =>
      read(async (url, request) => {
        const [fee] = readFields(await unary(url, 'GetStandardFee', request), 1)
        if (fee === undefined) throw new Error('RPC returned no standard fee')
        if (typeof fee !== 'number' || !isValidMarginalFeeZats(fee))
          throw new Error('RPC returned an invalid standard fee')
        return fee
      }),
    lookupTransaction: (txid: string) =>
      read(async (url, request, primary) => {
        const tx = await getTransaction(url, txid, request)
        if (!tx) {
          if (!primary) throw new Error('Unconfirmed fallback lookup')
          return { status: 'notfound' } as const
        }
        if (!tx.height) return { status: 'mempool' } as const
        const tip = await getLatestBlockHeight(pool.id, url, request)
        if (tip < tx.height) throw new Error('Transaction height exceeds chain tip')
        return {
          status: 'confirmed',
          confirmations: tip - tx.height + 1,
          blockHeight: tx.height,
          tip
        } as const
      }),
    async getBlockHeightByTime(timestamp: number, timeoutMs = 60_000) {
      if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 0xffffffff)
        throw new Error('Invalid block timestamp')
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid lookup timeout')
      const deadline = AbortSignal.timeout(timeoutMs)
      const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
      return read(
        async (url, request) => {
          const time = (height: number) => getBlockTime(url, height, request)
          let lower = getFullZcashRecoveryBirthdayHeight(pool.id)
          let upper = await getLatestBlockHeight(pool.id, url, request)
          if (upper < lower || timestamp <= (await time(lower))) return 0
          if (timestamp >= (await time(upper))) return upper
          while (upper - lower > 1) {
            const middle = lower + Math.floor((upper - lower) / 2)
            if ((await time(middle)) < timestamp) lower = middle
            else upper = middle
          }
          return upper
        },
        { ...options, signal }
      )
    }
  }
}

export function mempoolStreams(network: Network, urls: readonly string[]) {
  return lightwalletdNodes(network, urls).map(connect => async (signal: AbortSignal) => {
    const { baseUrl } = await connect({ signal })
    return getMempoolStream(baseUrl, signal)
  })
}

async function* getMempoolStream(base: string, signal: AbortSignal) {
  const frames = grpcStream(endpoint(base, 'GetMempoolStream'), undefined, {
    signal,
    timeoutMs: 30_000,
    idleMs: 180_000,
    maxBytes: MAX_TRANSACTION_BYTES
  })
  let count = 0
  let bytes = 0
  let consecutiveInvalid = 0
  for await (const message of frames) {
    bytes += message.length
    if (++count >= 128 || bytes >= 8 * 1024 * 1024) {
      await waitForDelayOrAbort(0, signal)
      count = bytes = 0
    }
    let raw
    try {
      raw = rawTransaction(message)
    } catch (error) {
      if (++consecutiveInvalid >= 8) throw error
      continue
    }
    consecutiveInvalid = 0
    yield raw.data
  }
}
