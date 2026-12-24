import { FetchError, request, withFetchBatchTimeout, type RequestPurpose } from '@/lib/fetch'
import { broadcastTransaction } from './transaction-broadcast'

interface RpcEndpoint {
  readonly url: string
}

interface JsonRpcRequest {
  readonly jsonrpc: '2.0'
  readonly id: number
  readonly method: string
  readonly params: readonly unknown[] | Readonly<Record<string, unknown>>
}

interface JsonRpcRequestOptions {
  readonly timeoutMs: number
  readonly maxBytes: number
  readonly signal?: AbortSignal
  readonly purpose?: RequestPurpose
}

export type JsonRpcHttpResponse =
  | { readonly ok: false; readonly status: number }
  | { readonly ok: true; readonly validJson: false }
  | { readonly ok: true; readonly validJson: true; readonly body: unknown }

export type JsonRpcTransport = <Result>(
  url: string,
  request: JsonRpcRequest,
  options: JsonRpcRequestOptions & {
    readonly decode: (response: JsonRpcHttpResponse) => Result
    readonly isRejection?: (error: unknown) => boolean
  },
  fetcher?: typeof fetch
) => Promise<Result>

export const directJsonRpcTransport: JsonRpcTransport = async (
  url,
  request,
  { decode, isRejection: _isRejection, ...options },
  fetcher
) => decode(await fetchJsonRpcResponse(url, request, options, fetcher))

export async function fetchJsonRpcResponse(
  url: string,
  payload: JsonRpcRequest,
  options: JsonRpcRequestOptions,
  fetcher?: typeof fetch
): Promise<JsonRpcHttpResponse> {
  const response = await request(url, {
    ...options,
    json: payload,
    fetcher,
    responseType: 'response',
    acceptHttpErrors: 'status-only'
  })
  if (!response.ok) return { ok: false, status: response.status }
  try {
    const body: unknown = await response.json()
    return { ok: true, validJson: true, body }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { ok: true, validJson: false }
  }
}

function isRetryableJsonRpcResponse(response: JsonRpcHttpResponse, requestId: number): boolean {
  if (!response.ok) {
    return (
      response.status === 401 ||
      response.status === 403 ||
      response.status === 429 ||
      response.status >= 500
    )
  }
  if (!response.validJson) return true
  const decoded = response.body
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return true
  const envelope = decoded as Record<string, unknown>
  if (envelope.jsonrpc !== '2.0' || envelope.id !== requestId) return true
  const error = envelope.error
  if (error && typeof error === 'object' && !Array.isArray(error)) {
    const code = (error as Record<string, unknown>).code
    return code === 429 || code === -32_005
  }
  return !Object.prototype.hasOwnProperty.call(envelope, 'result')
}

export function createJsonRpcFailoverFetch(
  endpoints: readonly RpcEndpoint[],
  attest: (url: string, signal?: AbortSignal) => Promise<void>,
  fetchImplementation?: typeof fetch
): JsonRpcTransport {
  if (endpoints.length === 0) throw new Error('No RPC endpoints configured')
  const verified = new Set<string>()
  let activeIndex = 0

  async function verify(url: string, signal: AbortSignal) {
    signal.throwIfAborted()
    if (verified.has(url)) return
    await attest(url, signal)
    signal.throwIfAborted()
    verified.add(url)
  }

  return async (
    _input,
    request,
    { decode, isRejection, ...options },
    fetcher = fetchImplementation
  ) => {
    const { method, id } = request
    const startIndex = activeIndex
    const submit = (url: string, signal: AbortSignal) =>
      fetchJsonRpcResponse(url, request, { ...options, signal }, fetcher)
    if (method === 'sendTransaction' || method === 'broadcast_tx_async') {
      const ordered = [...endpoints.slice(startIndex), ...endpoints.slice(0, startIndex)]
      return withFetchBatchTimeout(
        options.timeoutMs,
        signal =>
          broadcastTransaction(
            ordered,
            async ({ url }, attemptSignal) => {
              await verify(url, attemptSignal)
              try {
                const response = await submit(url, attemptSignal)
                attemptSignal.throwIfAborted()
                return decode(response)
              } catch (error) {
                if (!attemptSignal.aborted && !isRejection?.(error)) verified.delete(url)
                throw error
              }
            },
            { signal, isRejection, url: endpoint => endpoint.url }
          ),
        options.signal
      )
    }
    const mayRetry = method !== 'broadcast_tx_commit'
    let lastError: unknown
    const response = await withFetchBatchTimeout(
      options.timeoutMs,
      async signal => {
        for (let offset = 0; offset < endpoints.length; offset += 1) {
          signal.throwIfAborted()
          const index = (startIndex + offset) % endpoints.length
          const url = endpoints[index].url
          try {
            await verify(url, signal)
          } catch (error) {
            if (!FetchError.canRetry(error)) throw error
            verified.delete(url)
            signal.throwIfAborted()
            lastError = error
            continue
          }
          try {
            const response = await submit(url, signal)
            signal.throwIfAborted()
            if (mayRetry && isRetryableJsonRpcResponse(response, id)) {
              lastError = new Error('RPC endpoint returned an invalid or unavailable response')
              verified.delete(url)
              continue
            }
            activeIndex = index
            return response
          } catch (error) {
            if (!FetchError.canRetry(error)) throw error
            signal.throwIfAborted()
            verified.delete(url)
            if (!mayRetry) throw error
            lastError = error
          }
        }
        throw lastError ?? new Error('All RPC endpoints are unavailable')
      },
      options.signal
    )
    return decode(response)
  }
}
