import { waitForSharedPromise } from '@/lib/async-utils'
import {
  FetchError,
  FetchTimeoutError,
  request,
  withFetchBatchTimeout,
  type RequestPurpose
} from '@/lib/fetch'
import { broadcastTransaction } from './transaction-broadcast'

const DEFAULT_RPC_COOLDOWN_MS = 60_000
const MAX_RPC_COOLDOWN_MS = 300_000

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
  | { readonly ok: false; readonly status: number; readonly retryAfterMs?: number }
  | { readonly ok: true; readonly validJson: false; readonly retryAfterMs?: number }
  | {
      readonly ok: true
      readonly validJson: true
      readonly body: unknown
      readonly retryAfterMs?: number
    }

/** URLs in `blockedUntil` stay skipped until that timestamp. Omit it to keep a sticky endpoint. */
export interface JsonRpcEndpointCooldown {
  readonly blockedUntil: Map<string, number>
  readonly now?: () => number
}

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
  const retryAfter = retryAfterField(response.headers.get('retry-after'))
  if (!response.ok) return { ok: false, status: response.status, ...retryAfter }
  try {
    const body: unknown = await response.json()
    return { ok: true, validJson: true, body, ...retryAfter }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { ok: true, validJson: false, ...retryAfter }
  }
}

function retryAfterField(value: string | null): { readonly retryAfterMs?: number } {
  const retryAfterMs = parseRetryAfterMs(value)
  return retryAfterMs === undefined ? {} : { retryAfterMs }
}

function parseRetryAfterMs(value: string | null): number | undefined {
  if (value === null) return undefined
  const normalized = value.trim()
  if (/^[0-9]+$/.test(normalized)) {
    const milliseconds = Number(normalized) * 1_000
    return Number.isSafeInteger(milliseconds) ? milliseconds : undefined
  }
  const retryAt = Date.parse(normalized)
  if (!Number.isFinite(retryAt)) return undefined
  const delay = retryAt - Date.now()
  return Number.isSafeInteger(delay) ? Math.max(0, delay) : undefined
}

function cooldownMs(retryAfterMs: number | undefined): number {
  if (retryAfterMs === undefined || !Number.isFinite(retryAfterMs) || retryAfterMs < 0) {
    return DEFAULT_RPC_COOLDOWN_MS
  }
  return Math.min(MAX_RPC_COOLDOWN_MS, retryAfterMs)
}

function rateLimitDelay(
  response: JsonRpcHttpResponse,
  requestId: number
): number | undefined | null {
  if (!response.ok) return response.status === 429 ? response.retryAfterMs : null
  if (!response.validJson) return null
  const decoded = response.body
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null
  const envelope = decoded as Record<string, unknown>
  if (envelope.id !== requestId) return null
  const error = envelope.error
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null
  const code = (error as Record<string, unknown>).code
  if (code !== 429 && code !== -32_005) return null
  return response.retryAfterMs
}

function isTimeoutFailure(error: unknown): boolean {
  return (
    error instanceof FetchTimeoutError ||
    (error instanceof DOMException && error.name === 'TimeoutError')
  )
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

function resolveJsonRpcFailoverEndpoints(
  endpoints: readonly RpcEndpoint[] | (() => readonly RpcEndpoint[])
): readonly RpcEndpoint[] {
  const current = (typeof endpoints === 'function' ? endpoints() : endpoints).slice(0, 5)
  if (current.length === 0) throw new Error('No RPC endpoints configured')
  return current
}

export function createJsonRpcFailoverFetch(
  endpoints: readonly RpcEndpoint[] | (() => readonly RpcEndpoint[]),
  attest: (url: string, signal?: AbortSignal) => Promise<void>,
  fetchImplementation?: typeof fetch,
  cooldown?: JsonRpcEndpointCooldown
): JsonRpcTransport {
  const verified = new Set<string>()
  const attesting = new Map<string, Promise<void>>()
  let activeIndex = 0
  const clock = () => cooldown?.now?.() ?? Date.now()
  const cooling = (url: string) => {
    const until = cooldown?.blockedUntil.get(url)
    return until !== undefined && until > clock()
  }
  const cool = (url: string, retryAfterMs: number | undefined) => {
    cooldown?.blockedUntil.set(url, clock() + cooldownMs(retryAfterMs))
  }
  const attestUrl = (url: string): Promise<void> => {
    const current = attesting.get(url)
    if (current) return current
    let started: Promise<void>
    try {
      // One caller's abort must not cancel the chain check shared with the others.
      started = Promise.resolve(attest(url))
    } catch (error) {
      started = Promise.reject(error)
    }
    const pending = started.finally(() => {
      if (attesting.get(url) === pending) attesting.delete(url)
    })
    attesting.set(url, pending)
    return pending
  }

  async function verify(url: string, signal: AbortSignal) {
    signal.throwIfAborted()
    if (verified.has(url)) return
    await waitForSharedPromise(attestUrl(url), signal)
    signal.throwIfAborted()
    verified.add(url)
  }

  return async (
    _input,
    payload,
    { decode, isRejection, ...options },
    fetcher = fetchImplementation
  ) => {
    const currentEndpoints = resolveJsonRpcFailoverEndpoints(endpoints)
    const { method, id } = payload
    const startIndex = cooldown ? 0 : activeIndex % currentEndpoints.length
    const submit = async (url: string, signal: AbortSignal, timeoutMs = options.timeoutMs) => {
      const response = await fetchJsonRpcResponse(
        url,
        payload,
        { ...options, timeoutMs, signal },
        fetcher
      )
      signal.throwIfAborted()
      const limited = rateLimitDelay(response, id)
      if (limited !== null) cool(url, limited)
      return response
    }
    if (method === 'sendTransaction' || method === 'broadcast_tx_async') {
      const ordered = [
        ...currentEndpoints.slice(startIndex),
        ...currentEndpoints.slice(0, startIndex)
      ].filter(({ url }) => !cooling(url))
      return withFetchBatchTimeout(
        options.timeoutMs,
        signal =>
          broadcastTransaction(
            ordered,
            async ({ url }, attemptSignal) => {
              await verify(url, attemptSignal)
              try {
                return decode(await submit(url, attemptSignal))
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
    const endpointBudgetMs = mayRetry
      ? Math.max(1, Math.floor(options.timeoutMs / currentEndpoints.length))
      : options.timeoutMs
    const response = await withFetchBatchTimeout(
      options.timeoutMs,
      async signal => {
        let lastError: unknown
        for (let offset = 0; offset < currentEndpoints.length; offset += 1) {
          signal.throwIfAborted()
          const index = (startIndex + offset) % currentEndpoints.length
          const url = currentEndpoints[index].url
          if (cooling(url)) continue
          let dispatched = false
          try {
            const response = await withFetchBatchTimeout(
              endpointBudgetMs,
              async attemptSignal => {
                await verify(url, attemptSignal)
                dispatched = true
                return submit(url, attemptSignal, endpointBudgetMs)
              },
              signal
            )
            signal.throwIfAborted()
            if (mayRetry && isRetryableJsonRpcResponse(response, id)) {
              lastError = new Error('RPC endpoint returned an invalid or unavailable response')
              verified.delete(url)
              continue
            }
            if (!cooldown) activeIndex = index
            return response
          } catch (error) {
            signal.throwIfAborted()
            if (!FetchError.canRetry(error)) throw error
            verified.delete(url)
            if (dispatched && !mayRetry) throw error
            lastError = error
          }
        }
        if (isTimeoutFailure(lastError)) throw new FetchTimeoutError(options.timeoutMs)
        throw lastError ?? new Error('All RPC endpoints are unavailable')
      },
      options.signal
    )
    return decode(response)
  }
}
