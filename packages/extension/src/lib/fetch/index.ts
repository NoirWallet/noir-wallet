import { DEFAULT_REQUEST_TIMEOUT_MS } from '../../config/extension.ts'
import { waitForDelayOrAbort, waitForSharedPromise } from '../async-utils.ts'
import { decodeJsonResponse, httpError, readBoundedResponseBytes } from './response.ts'
import {
  resolveRequestTransport,
  type RequestTransport,
  type TransportResolver
} from '../../infrastructure/transport/fetch-router.ts'
import type { RequestPurpose } from '../../core/transport/route-policy.ts'
import {
  FetchError,
  FetchHttpError,
  FetchResponseTooLargeError,
  FetchTimeoutError
} from './errors.ts'

export { FetchError, FetchHttpError, FetchResponseTooLargeError, FetchTimeoutError }
export type { RequestPurpose }

export const PUBLIC_ASSET_OPTIONS = { cache: 'default', redirect: 'follow' } as const

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

type Input = RequestInfo | URL

export interface ReadRetryOptions {
  maxRetries?: number
  baseDelayMs?: number
  maxDelayMs?: number
  jitter?: boolean
}

export async function retryFetchRead<T>(
  read: () => Promise<T>,
  {
    maxRetries = 2,
    baseDelayMs = 250,
    maxDelayMs = 2_000,
    jitter = true,
    signal
  }: ReadRetryOptions & { signal?: AbortSignal } = {}
): Promise<T> {
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) {
    throw new RangeError('Invalid retry configuration')
  }
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    try {
      return await read()
    } catch (error) {
      if (
        attempt >= maxRetries ||
        signal?.aborted ||
        !(error instanceof Error && 'retryable' in error && error.retryable === true) ||
        !FetchError.canRetry(error)
      ) {
        throw error
      }
      const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt)
      const delay = jitter ? Math.min(maxDelayMs, exponential * (0.5 + Math.random())) : exponential
      await waitForDelayOrAbort(delay, signal)
    }
  }
}

export interface RequestOptions extends RequestInit {
  json?: unknown
  purpose?: RequestPurpose
  timeoutMs?: number
  maxBytes?: number
  fetcher?: typeof fetch
  errorDetails?: boolean
}

type ResponseOptions = RequestOptions & {
  responseType: 'response'
  acceptHttpErrors?: boolean | 'status-only'
}

type StreamOptions = Omit<RequestOptions, 'maxBytes'> & {
  responseType: 'stream'
  signal: AbortSignal
}

interface WorkerTransport {
  direct: typeof fetch
  resolve?: TransportResolver
  check?: (input: Input, response: Response) => Response
}

const streamingTransports = new WeakMap<typeof fetch, WorkerTransport>()
const batchDeadlines = new WeakMap<AbortSignal, (transport: RequestTransport) => void>()

function timeoutFailure(timeoutMs: number, transport: RequestTransport | null) {
  const cause = new FetchTimeoutError(timeoutMs)
  return transport
    ? FetchError.transport('unknown', { cause, submission: transport.submission })
    : cause
}

function fetchDeadline(directTimeoutMs: number | undefined, parent?: AbortSignal | null) {
  const controller = new AbortController()
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
  const started = performance.now()
  let timeoutMs = directTimeoutMs ?? 0
  let selected: RequestTransport | null = null
  const abort = () => controller.abort(timeoutFailure(timeoutMs, selected))
  let timer = directTimeoutMs === undefined ? undefined : setTimeout(abort, timeoutMs)
  function select(transport: RequestTransport) {
    if (parent) batchDeadlines.get(parent)?.(transport)
    if (!selected || transport.submission) selected = transport
    if (transport.timeoutMs <= timeoutMs || signal.aborted) return
    timeoutMs = transport.timeoutMs
    clearTimeout(timer)
    timer = setTimeout(abort, started + timeoutMs - performance.now())
  }
  return { signal, select, clear: () => clearTimeout(timer) }
}

export async function withFetchBatchTimeout<T>(
  directTimeoutMs: number | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal
): Promise<T> {
  const deadline = fetchDeadline(directTimeoutMs, parent)
  batchDeadlines.set(deadline.signal, deadline.select)
  try {
    return await run(deadline.signal)
  } finally {
    deadline.clear()
    batchDeadlines.delete(deadline.signal)
  }
}

function callerSignal(input: Input, init: RequestInit) {
  return init.signal === undefined && input instanceof Request ? input.signal : init.signal
}

async function dispatch(
  input: Input,
  init: RequestInit,
  { fetcher, purpose, timeoutMs }: RequestOptions,
  deadline?: ReturnType<typeof fetchDeadline>,
  worker = streamingTransports.get(fetch)
): Promise<Response> {
  let signal = deadline?.signal ?? callerSignal(input, init)
  signal?.throwIfAborted()
  const resolve = worker?.resolve ?? resolveRequestTransport
  const transport = resolve ? await resolve(input, init, purpose, signal) : null
  signal?.throwIfAborted()
  if (transport) deadline?.select(transport)
  else if (!deadline && timeoutMs !== undefined) {
    const timeout = AbortSignal.timeout(timeoutMs)
    signal = signal ? AbortSignal.any([signal, timeout]) : timeout
  }
  const send = transport?.fetcher ?? fetcher ?? worker?.direct ?? fetch
  const response = await send(input, { ...init, signal })
  if (signal?.aborted) {
    void response.body?.cancel().catch(() => {})
    throw signal.reason
  }
  return !deadline && worker?.check ? worker.check(input, response) : response
}

export function createStreamingFetch(
  fetcher: typeof fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  resolve?: TransportResolver,
  check?: WorkerTransport['check']
): typeof fetch {
  const worker = { direct: fetcher, resolve, check }
  const wasmFetch: typeof fetch = (input, init = {}) =>
    dispatch(input, init, { timeoutMs }, undefined, worker)
  streamingTransports.set(wasmFetch, worker)
  return wasmFetch
}

export function request(input: Input, options: ResponseOptions | StreamOptions): Promise<Response>
export function request(
  input: Input,
  options: RequestOptions & { responseType: 'jsonResponse'; acceptHttpErrors?: boolean }
): Promise<ReturnType<typeof decodeJsonResponse>>
export function request(
  input: Input,
  options: RequestOptions & { responseType: 'arrayBuffer' }
): Promise<ArrayBuffer>
export function request<Result = unknown>(
  input: Input,
  options?: RequestOptions & { responseType?: 'json' }
): Promise<Result>
export async function request(
  input: Input,
  options: RequestOptions & {
    responseType?: 'json' | 'jsonResponse' | 'response' | 'arrayBuffer' | 'stream'
    acceptHttpErrors?: ResponseOptions['acceptHttpErrors']
  } = {}
): Promise<unknown> {
  const {
    responseType = 'json',
    json,
    timeoutMs,
    purpose,
    fetcher,
    maxBytes = DEFAULT_MAX_BYTES,
    acceptHttpErrors = responseType === 'jsonResponse',
    errorDetails = true,
    ...init
  } = options
  if (!(input instanceof Request)) {
    init.method ??= json === undefined ? 'GET' : 'POST'
    init.cache ??= 'no-store'
    init.credentials ??= 'omit'
    init.redirect ??= 'error'
    init.referrerPolicy ??= 'no-referrer'
  }
  if (json !== undefined || responseType === 'json' || responseType === 'jsonResponse') {
    const headers = new Headers(
      init.headers ?? (input instanceof Request ? input.headers : undefined)
    )
    if (!headers.has('Accept')) headers.set('Accept', 'application/json')
    if (json !== undefined) {
      if (init.body != null) throw new TypeError('Specify either json or body')
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
      init.body = JSON.stringify(json)
    }
    init.headers = headers
  }
  if (responseType === 'stream') return dispatch(input, init, { fetcher, purpose, timeoutMs })

  const deadline = fetchDeadline(timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, callerSignal(input, init))
  const { signal } = deadline
  async function run() {
    const response = await dispatch(input, init, { fetcher, purpose }, deadline)
    if (!response.ok && !acceptHttpErrors) throw await httpError(response, signal, errorDetails)
    if (!response.ok && acceptHttpErrors === 'status-only') {
      void response.body?.cancel().catch(() => {})
      return new Response(null, response)
    }
    const bytes = await readBoundedResponseBytes(response, maxBytes, signal)
    if (responseType === 'arrayBuffer') return bytes.buffer
    if (responseType === 'response') return new Response(bytes.byteLength ? bytes : null, response)
    const decoded = decodeJsonResponse(response, bytes)
    if (responseType === 'jsonResponse') return decoded
    if (decoded.parseError) throw decoded.parseError
    return decoded.body
  }
  try {
    return await waitForSharedPromise(run(), signal)
  } finally {
    deadline.clear()
  }
}

export function createSharedPublicJsonRequest(url: string, intervalMs: number) {
  let pending: Promise<ReturnType<typeof decodeJsonResponse>> | undefined
  let refreshAt = 0
  return async ({ maxBytes = DEFAULT_MAX_BYTES }: { maxBytes?: number } = {}) => {
    const now = Date.now()
    if (!pending || now >= refreshAt) {
      refreshAt = Infinity
      pending = request(url, { responseType: 'jsonResponse', acceptHttpErrors: false }).finally(
        () => {
          refreshAt = now + intervalMs
        }
      )
    }
    const { body, byteLength, parseError } = await pending
    if (byteLength > maxBytes) throw new FetchResponseTooLargeError(maxBytes)
    if (parseError) throw parseError
    return body
  }
}
