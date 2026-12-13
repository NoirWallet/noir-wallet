import { createStreamingFetch } from '@/lib/fetch-utils'

const WASM_REQUEST_TIMEOUT_MS = 90_000
const TRANSPARENT_HISTORY_RPC = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/GetTaddressTxids'
const MAX_TRAILER_BYTES = 8_192

interface WasmWorkerRuntime {
  Window?: unknown
  window?: unknown
  fetch: typeof globalThis.fetch
  setTimeout: typeof globalThis.setTimeout
  clearTimeout: typeof globalThis.clearTimeout
  performance: Performance
}

function requireSuccessfulHistoryStream(response: Response): Response {
  if (!response.ok) return response
  const status = response.headers.get('grpc-status')
  if (status !== null && (status !== '0' || response.headers.get('content-length') === '0')) {
    return response
  }
  if (
    !response.body ||
    !/^application\/grpc-web(?:\+proto)?(?:;|$)/i.test(response.headers.get('content-type') ?? '')
  ) {
    throw new Error('Invalid transparent history stream')
  }

  const header = new Uint8Array(5)
  let headerLength = 0
  let remaining = 0
  let trailer: Uint8Array | undefined
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        let offset = 0
        while (offset < chunk.length) {
          if (remaining > 0) {
            const payload = chunk.subarray(offset, offset + remaining)
            if (trailer) trailer.set(payload, trailer.length - remaining)
            else controller.enqueue(payload)
            remaining -= payload.length
            offset += payload.length
            continue
          }
          if (trailer) throw new Error('Transparent history stream continued after its trailer')

          const prefix = chunk.subarray(offset, offset + header.length - headerLength)
          header.set(prefix, headerLength)
          headerLength += prefix.length
          offset += prefix.length
          if (headerLength < header.length) continue

          remaining = new DataView(header.buffer).getUint32(1)
          headerLength = 0
          if (header[0] === 0x80 && remaining <= MAX_TRAILER_BYTES) {
            trailer = new Uint8Array(header.length + remaining)
            trailer.set(header)
          } else if (header[0] === 0 || header[0] === 1) {
            controller.enqueue(header.slice())
          } else {
            throw new Error('Invalid transparent history stream frame')
          }
        }
      },
      flush(controller) {
        if (!trailer || remaining !== 0) throw new Error('Incomplete transparent history stream')
        const text = new TextDecoder().decode(trailer.subarray(header.length))
        const statuses = [...text.matchAll(/^grpc-status:[ \t]*([^\r\n]*)/gim)]
        if (statuses.length !== 1 || statuses[0][1].trim() !== '0') {
          throw new Error('Transparent history stream failed')
        }
        controller.enqueue(trailer)
      }
    })
  )
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  })
}

/** Supply the Window APIs requested by voting WASM inside the dedicated worker. */
export function installWasmWorkerWindowCompatibility(runtime: WasmWorkerRuntime): void {
  if (runtime.window != null) return
  if (
    typeof runtime.fetch !== 'function' ||
    typeof runtime.setTimeout !== 'function' ||
    typeof runtime.clearTimeout !== 'function' ||
    typeof runtime.performance?.now !== 'function'
  ) {
    throw new Error('Voting WASM requires Worker fetch, timers, and performance APIs')
  }

  const WasmWorkerWindow = function WasmWorkerWindow() {}
  const fetch = runtime.fetch.bind(runtime)
  const wasmFetch = createStreamingFetch(async (input, init) => {
    const response = await fetch(input, init)
    const url = input instanceof Request ? input.url : input
    return new URL(url, globalThis.location?.href).pathname.endsWith(TRANSPARENT_HISTORY_RPC)
      ? requireSuccessfulHistoryStream(response)
      : response
  }, WASM_REQUEST_TIMEOUT_MS)
  runtime.fetch = wasmFetch
  let compatibilityWindow: object
  Object.defineProperty(WasmWorkerWindow, Symbol.hasInstance, {
    value: (candidate: unknown) => candidate === runtime || candidate === compatibilityWindow
  })
  compatibilityWindow = Object.freeze(
    Object.assign(Object.create(WasmWorkerWindow.prototype), {
      fetch: wasmFetch,
      setTimeout: (...args: Parameters<WasmWorkerRuntime['setTimeout']>) =>
        runtime.setTimeout(...args),
      clearTimeout: (handle: number | undefined) => runtime.clearTimeout(handle),
      performance: runtime.performance
    })
  )

  Object.defineProperty(runtime, 'Window', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: WasmWorkerWindow
  })
  Object.defineProperty(runtime, 'window', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: compatibilityWindow
  })
}
