import { FetchError, FetchResponseTooLargeError, FetchTimeoutError, request } from '@/lib/fetch'

export type ApiQueryValue = string | number | boolean | null | undefined
export type ApiQuery = Record<string, ApiQueryValue | readonly ApiQueryValue[]>

export type ApiFailure =
  | { readonly kind: 'aborted' }
  | { readonly kind: 'timeout'; readonly cause: unknown }
  | { readonly kind: 'too-large'; readonly cause: unknown }
  | { readonly kind: 'network'; readonly cause: unknown }
  | { readonly kind: 'invalid-json'; readonly status: number; readonly cause: unknown }
  | { readonly kind: 'http'; readonly status: number; readonly payload: unknown }
  | {
      readonly kind: 'api-code'
      readonly status: number
      readonly code: unknown
      readonly payload: unknown
    }
  | { readonly kind: 'invalid-envelope'; readonly status: number; readonly payload: unknown }

export interface ApiClientOptions {
  readonly baseUrl: string
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
  readonly maxBytes?: number
}

export interface ApiRequestOptions {
  readonly query?: ApiQuery
  readonly body?: unknown
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly maxBytes?: number
  readonly headers?: Record<string, string>
  readonly requestInit?: Pick<RequestInit, 'cache' | 'redirect'>
}

export interface ApiRetryPolicy {
  readonly maxRetries: number
  readonly baseDelayMs?: number
  readonly maxDelayMs?: number
  readonly jitter?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function queryString(query?: ApiQuery): string {
  const params = new URLSearchParams()
  for (const [key, input] of Object.entries(query ?? {})) {
    if (!key || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) throw new TypeError('Invalid query key')
    for (const value of Array.isArray(input) ? input : [input]) {
      if (value === null || value === undefined) continue
      if (
        typeof value !== 'string' &&
        typeof value !== 'boolean' &&
        (typeof value !== 'number' || !Number.isFinite(value))
      ) {
        throw new TypeError('Invalid query value')
      }
      params.append(key, String(value))
    }
  }
  return params.toString()
}

/** Shared HTTP origin, query, Bearer auth, JSON envelope, and retry helpers. */
export abstract class ApiClient {
  protected readonly origin: URL
  private readonly fetcher: typeof fetch | undefined
  private readonly timeoutMs: number | undefined
  private readonly maxBytes: number | undefined

  constructor(options: ApiClientOptions) {
    this.origin = this.validateOrigin(options.baseUrl)
    this.fetcher = options.fetch
    this.timeoutMs = options.timeoutMs
    this.maxBytes = options.maxBytes
  }

  protected validateOrigin(baseUrl: string): URL {
    const url = new URL(baseUrl)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new TypeError('API requires an HTTP(S) origin without credentials')
    }
    return url
  }

  protected abstract authorization(): Promise<string | undefined>

  protected abstract toError(failure: ApiFailure, context?: unknown): Error

  protected queryString(query?: ApiQuery): string {
    return queryString(query)
  }

  protected buildUrl(path: string, query?: ApiQuery, origin: URL = this.origin): URL {
    const url = new URL(path, origin)
    const search = this.queryString(query)
    if (search) url.search = search
    return url
  }

  protected unwrapEnvelope(payload: unknown, status: number): unknown {
    if (
      !isRecord(payload) ||
      typeof payload.code !== 'number' ||
      (payload.msg !== undefined && typeof payload.msg !== 'string')
    ) {
      throw this.toError({ kind: 'invalid-envelope', status, payload })
    }
    if (payload.code !== 0) {
      throw this.toError({ kind: 'api-code', status, code: payload.code, payload })
    }
    if (!('data' in payload)) {
      throw this.toError({ kind: 'invalid-envelope', status, payload })
    }
    return payload.data
  }

  protected async requestJson(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options: ApiRequestOptions = {},
    origin: URL = this.origin
  ): Promise<{
    status: number
    ok: boolean
    payload: unknown
    byteLength: number
    parseError?: unknown
  }> {
    if (options.signal?.aborted) throw this.toError({ kind: 'aborted' })
    let token: string | undefined
    try {
      token = await this.authorization()
    } catch (cause) {
      throw this.toError({ kind: 'network', cause })
    }
    const url = this.buildUrl(path, options.query, origin)
    try {
      const result = await request(url.toString(), {
        method,
        signal: options.signal,
        ...(options.requestInit ?? {}),
        headers: {
          ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
          Accept: 'application/json',
          ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(options.headers ?? {})
        },
        json: options.body,
        responseType: 'jsonResponse',
        acceptHttpErrors: true,
        fetcher: this.fetcher,
        timeoutMs: options.timeoutMs ?? this.timeoutMs,
        maxBytes: options.maxBytes ?? this.maxBytes
      })
      return {
        status: result.status,
        ok: result.ok,
        payload: result.body,
        byteLength: result.byteLength,
        ...('parseError' in result ? { parseError: result.parseError } : {})
      }
    } catch (error) {
      throw this.classifyTransportError(error, options.signal)
    }
  }

  protected classifyTransportError(error: unknown, signal?: AbortSignal): Error {
    if (error instanceof Error && error.name === 'AbortError') {
      return this.toError({ kind: 'aborted' })
    }
    if (signal?.aborted) return this.toError({ kind: 'aborted' })
    if (error instanceof FetchTimeoutError) return this.toError({ kind: 'timeout', cause: error })
    if (error instanceof FetchResponseTooLargeError) {
      return this.toError({ kind: 'too-large', cause: error })
    }
    if (error instanceof FetchError) return this.toError({ kind: 'network', cause: error })
    return this.toError({ kind: 'network', cause: error })
  }

  protected async withRetry<T>(
    run: () => Promise<T>,
    policy: ApiRetryPolicy,
    signal: AbortSignal | undefined,
    shouldRetry: (error: unknown) => boolean
  ): Promise<T> {
    if (!Number.isSafeInteger(policy.maxRetries) || policy.maxRetries < 0) {
      throw new TypeError('Invalid retry configuration')
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await run()
      } catch (failure) {
        if (!shouldRetry(failure) || attempt >= policy.maxRetries || signal?.aborted) {
          throw failure
        }
        const baseDelay = policy.baseDelayMs ?? 250
        const maxDelay = policy.maxDelayMs ?? 2_000
        const jitter = policy.jitter ?? true
        const exponential = Math.min(maxDelay, baseDelay * 2 ** attempt)
        const delay = jitter ? Math.min(maxDelay, exponential * (0.5 + Math.random())) : exponential
        await this.waitForRetry(delay, signal)
      }
    }
  }

  private waitForRetry(delay: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(this.toError({ kind: 'aborted' }))
        return
      }
      const onAbort = () => {
        clearTimeout(timer)
        reject(this.toError({ kind: 'aborted' }))
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, delay)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}
