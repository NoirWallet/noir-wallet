/** Request helpers shared by the signup (api.ts) and feedback (feedback-api.ts) endpoints. */

/** A request the endpoint refuses, with the HTTP status and the error code it answers with */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    super(code)
  }
}

/** The request body as JSON, read with a size cap and a 2-second limit */
export async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  if (!request.body) throw new RequestError(400, 'INVALID_REQUEST')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let timedOut = false
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  const timeout = setTimeout(() => {
    timedOut = true
    cancel()
  }, 2_000)
  request.signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      if (request.signal.aborted) throw new RequestError(408, 'REQUEST_TIMEOUT')
      const chunk = await reader.read().catch((error: unknown) => {
        if (timedOut || request.signal.aborted) throw new RequestError(408, 'REQUEST_TIMEOUT')
        throw error
      })
      if (timedOut || request.signal.aborted) throw new RequestError(408, 'REQUEST_TIMEOUT')
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes) throw new RequestError(413, 'REQUEST_TOO_LARGE')
      chunks.push(chunk.value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
    } catch {
      throw new RequestError(400, 'INVALID_REQUEST')
    }
  } finally {
    clearTimeout(timeout)
    request.signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
