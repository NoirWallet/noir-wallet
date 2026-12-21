import { FetchHttpError, FetchResponseTooLargeError } from './errors.ts'

const MAX_ERROR_BYTES = 16 * 1024

export function decodeJsonResponse(response: Response, bytes: Uint8Array) {
  const { ok, status } = response
  const text = new TextDecoder().decode(bytes)
  try {
    const body: unknown = JSON.parse(text)
    return { ok, status, byteLength: bytes.byteLength, body }
  } catch (parseError) {
    return { ok, status, byteLength: bytes.byteLength, body: text, parseError }
  }
}

function joinChunks(chunks: Uint8Array[], length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

async function readBody(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
  truncate = false
): Promise<{ bytes: Uint8Array<ArrayBuffer>; truncated: boolean }> {
  const lengthHeader = response.headers.get('content-length')
  const contentLength = lengthHeader === null ? NaN : Number(lengthHeader)
  if (!truncate && Number.isFinite(contentLength) && contentLength > maxBytes) {
    void response.body?.cancel().catch(() => {})
    throw new FetchResponseTooLargeError(maxBytes)
  }
  if (!response.body) return { bytes: new Uint8Array(0), truncated: false }

  if (signal?.aborted) {
    void response.body.cancel().catch(() => {})
    throw signal.reason
  }
  const reader = response.body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal?.addEventListener('abort', cancel, { once: true })
  const chunks: Uint8Array[] = []
  let length = 0
  let finished = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        finished = true
        return { bytes: joinChunks(chunks, length), truncated: false }
      }
      if (length + value.byteLength > maxBytes) {
        if (!truncate) throw new FetchResponseTooLargeError(maxBytes)
        const remainder = maxBytes - length
        if (remainder > 0) chunks.push(value.subarray(0, remainder))
        return { bytes: joinChunks(chunks, maxBytes), truncated: true }
      }
      chunks.push(value)
      length += value.byteLength
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    if (!finished) cancel()
    reader.releaseLock()
  }
}

function readErrorDetail(
  bytes: Uint8Array,
  contentType: string,
  truncated: boolean
): string | undefined {
  const text = new TextDecoder().decode(bytes).trim()
  if (
    !text ||
    contentType.toLowerCase().includes('text/html') ||
    /^\s*(?:<!doctype\s+html|<html\b)/i.test(text)
  ) {
    return undefined
  }
  try {
    const json = JSON.parse(text)
    const field = json?.message ?? json?.error ?? json?.error_description ?? json?.detail
    if (typeof field === 'string' && field.trim()) return field.trim().slice(0, 300)
    if (field && typeof field === 'object' && typeof field.message === 'string') {
      return field.message.trim().slice(0, 300)
    }
  } catch {
    // Plain text errors are useful, but a truncated JSON document is not.
  }
  return truncated && contentType.toLowerCase().includes('json') ? undefined : text.slice(0, 300)
}

export async function readBoundedResponseBytes(
  response: Response,
  maximumBytes: number,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  const { bytes } = await readBody(response, maximumBytes, signal)
  return bytes
}

export async function httpError(response: Response, signal: AbortSignal, includeDetails: boolean) {
  if (!includeDetails) {
    void response.body?.cancel().catch(() => {})
    return new FetchHttpError(response.status, '')
  }
  let detail: string | undefined
  try {
    const { bytes, truncated } = await readBody(response, MAX_ERROR_BYTES, signal, true)
    detail = readErrorDetail(bytes, response.headers.get('content-type') ?? '', truncated)
  } catch {
    signal.throwIfAborted()
  }
  return new FetchHttpError(
    response.status,
    response.statusText,
    detail,
    response.headers.get('retry-after') ?? undefined
  )
}
