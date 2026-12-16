import { waitForSharedPromise } from '@/lib/async-utils'
import { fetchWithTimeout, getDefaultFetchTransport } from '@/lib/fetch-utils'

export const MAX_TRAILER_BYTES = 8192

export class GrpcError extends Error {
  constructor(readonly status: string) {
    super(`RPC returned gRPC status ${status}`)
  }
}

export function isGrpcWeb(response: Response) {
  return /^application\/grpc-web(?:\+proto)?(?:;|$)/i.test(
    response.headers.get('content-type') ?? ''
  )
}

export function trailerStatus(bytes: Uint8Array) {
  const text = new TextDecoder().decode(bytes)
  const statuses = [...text.matchAll(/^grpc-status:[ \t]*([^\r\n]*)/gim)]
  return statuses.length === 1 ? statuses[0][1].trim() : undefined
}

function request(payload?: Uint8Array): RequestInit {
  const body = new Uint8Array(5 + (payload?.length ?? 0))
  if (payload) {
    new DataView(body.buffer).setUint32(1, payload.length)
    body.set(payload, 5)
  }
  return {
    method: 'POST',
    headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' },
    body,
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer'
  }
}

function checkResponse(response: Response, label: string) {
  if (response.status === 501) throw new GrpcError('12')
  if (response.status !== 200) throw new Error(`RPC ${label} returned HTTP ${response.status}`)
  if (!isGrpcWeb(response)) {
    throw new Error(
      `RPC ${label} returned ${response.headers.get('content-type') || 'no'} content type`
    )
  }
}

class FrameReader {
  private readonly header = new Uint8Array(5)
  private target = this.header
  private filled = 0
  private status?: string

  constructor(private readonly maxBytes: number) {}

  *push(chunk: Uint8Array) {
    let offset = 0
    while (offset < chunk.length) {
      if (this.status !== undefined) throw new Error('Unexpected data after gRPC trailer')
      const part = chunk.subarray(offset, offset + this.target.length - this.filled)
      this.target.set(part, this.filled)
      this.filled += part.length
      offset += part.length
      if (this.filled < this.target.length) continue
      this.filled = 0
      const flags = this.header[0]
      if (this.target === this.header) {
        const length = new DataView(this.header.buffer).getUint32(1)
        if (flags !== 0 && flags !== 0x80) throw new Error('Invalid gRPC frame flags')
        if (length > (flags === 0 ? this.maxBytes : MAX_TRAILER_BYTES))
          throw new Error('Oversized gRPC frame')
        this.target = new Uint8Array(length)
        if (length) continue
      }
      const message = this.target
      this.target = this.header
      if (flags === 0) yield message
      else {
        const status = trailerStatus(message)
        if (!status || !/^\d+$/.test(status)) throw new Error('Invalid gRPC trailer')
        this.status = status
      }
    }
  }

  finish(requireTrailer = true) {
    if (
      this.filled ||
      this.target !== this.header ||
      (requireTrailer && this.status === undefined)
    ) {
      throw new Error('Incomplete gRPC stream')
    }
    return this.status
  }
}

interface GrpcOptions {
  signal?: AbortSignal
  fetcher?: typeof fetch
  timeoutMs: number
  maxBytes: number
}

export async function grpcUnary(
  url: string,
  payload: Uint8Array | undefined,
  options: GrpcOptions & { label: string; requireTrailer?: boolean }
): Promise<Uint8Array> {
  const { timeoutMs, maxBytes, signal, fetcher, label } = options
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('RPC request timed out')
  const response = await fetchWithTimeout(url, {
    ...request(payload),
    timeoutMs,
    maxBytes,
    signal,
    fetcher,
    acceptHttpErrors: 'status-only'
  })
  checkResponse(response, label)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const header = response.headers.get('grpc-status')
  if (header !== null && header !== '0') {
    if (bytes.length) throw new Error('Unexpected body with gRPC error header')
    throw new GrpcError(header)
  }
  const frames = new FrameReader(maxBytes)
  let message: Uint8Array | undefined
  for (const data of frames.push(bytes)) {
    if (message) throw new Error(`RPC ${label} returned multiple data frames`)
    message = data
  }
  const status = frames.finish(options.requireTrailer)
  if (status && status !== '0') {
    if (message) throw new Error('Unexpected data with gRPC error trailer')
    throw new GrpcError(status)
  }
  if (!message) throw new Error(`RPC ${label} returned no data frame`)
  return message
}

export async function* grpcStream(
  url: string,
  payload: Uint8Array | undefined,
  options: GrpcOptions & { signal: AbortSignal; idleMs: number }
) {
  const controller = new AbortController()
  const signal = AbortSignal.any([options.signal, controller.signal])
  const expire = () => controller.abort()
  let timer = setTimeout(expire, options.timeoutMs)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const cancel = () => void reader?.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    const fetcher = options.fetcher ?? getDefaultFetchTransport()
    const response = await waitForSharedPromise(
      fetcher(url, { ...request(payload), signal }),
      signal
    )
    reader = response.body?.getReader()
    signal.throwIfAborted()
    checkResponse(response, 'stream')
    const header = response.headers.get('grpc-status')
    if (header !== null && header !== '0') throw new GrpcError(header)
    if (!reader) return
    const frames = new FrameReader(options.maxBytes)
    clearTimeout(timer)
    timer = setTimeout(expire, options.idleMs)
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      for (const message of frames.push(value)) {
        signal.throwIfAborted()
        clearTimeout(timer)
        timer = setTimeout(expire, options.idleMs)
        yield message
      }
    }
    signal.throwIfAborted()
    const status = frames.finish()
    if (status && status !== '0') throw new GrpcError(status)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) cancel()
    reader?.releaseLock()
  }
}
