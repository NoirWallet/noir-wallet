import { request } from '@/lib/fetch'
import { readBusinessMessage } from './business-message'

export const NOIR_API_URL = __SERVICE_CONFIG__.noirApiUrl

/** Shared transport; feature clients restrict paths and authentication. */
export type TokenProvider = () => string | null | undefined | Promise<string | null | undefined>
export type QueryValue = string | number | boolean | null | undefined
export type Query = Record<string, QueryValue | readonly QueryValue[]>

export interface NoirApiClientOptions {
  baseUrl?: string
  tokenProvider?: TokenProvider
  fetch?: typeof fetch
}

export class NoirApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string | number | null,
    readonly userMessage?: string
  ) {
    super(message)
    this.name = 'NoirApiError'
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeCode(value: unknown): string | number | null {
  return (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value))
    ? value
    : null
}

function messageFor(status: number | null, code: string | number | null): string {
  return `Noir API request failed${status === null ? '' : ` (${status})`}${code === null ? '' : ` [${code}]`}`
}

function queryString(query?: Query): string {
  const params = new URLSearchParams()
  for (const [key, input] of Object.entries(query ?? {})) {
    if (!key || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) throw new TypeError('Invalid query key')
    for (const value of Array.isArray(input) ? input : [input]) {
      if (value === null || value === undefined) continue
      if (
        typeof value !== 'string' &&
        typeof value !== 'boolean' &&
        (typeof value !== 'number' || !Number.isFinite(value))
      )
        throw new TypeError('Invalid query value')
      params.append(key, String(value))
    }
  }
  return params.toString()
}

function segment(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..') {
    throw new TypeError('Invalid path identifier')
  }
  return encodeURIComponent(value)
}

/** Raw bodies, URLs, headers and tokens are never included in errors or logs. */
export class NoirApiClient {
  protected readonly origin: URL
  private readonly fetcher: typeof fetch
  private readonly tokenProvider: TokenProvider | undefined

  constructor(options: NoirApiClientOptions = {}) {
    const url = new URL(options.baseUrl ?? NOIR_API_URL)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    ) {
      throw new TypeError('Noir API requires an HTTP(S) origin without credentials or path')
    }
    this.origin = url
    this.fetcher =
      options.fetch ??
      (async (input, init) =>
        request(input, { ...init, responseType: 'response', acceptHttpErrors: 'status-only' }))
    this.tokenProvider = options.tokenProvider
  }

  protected isPublicRequest(_method: string, _path: string): boolean {
    return false
  }

  protected validatePath(path: string): void {
    if (!/^\/v1\/[a-zA-Z0-9/-]+$/.test(path) || path.includes('..') || path.includes('//')) {
      throw new TypeError('Invalid Noir API path')
    }
  }

  async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options: {
      query?: Query
      body?: unknown
      signal?: AbortSignal
      validate: (data: unknown) => data is T
    }
  ): Promise<T> {
    this.validatePath(path)
    const publicRequest = this.isPublicRequest(method, path)
    if (!publicRequest && this.origin.protocol !== 'https:') {
      throw new NoirApiError(
        'Authenticated Noir API requires HTTPS; production HTTP origin is disabled',
        null,
        null
      )
    }
    let token: string | null | undefined
    if (!publicRequest) {
      try {
        token = await this.tokenProvider?.()
      } catch {
        throw new NoirApiError('Noir API authentication unavailable', null, null)
      }
      if (typeof token !== 'string' || !token || /[\r\n]/.test(token)) {
        throw new NoirApiError('Noir API authentication unavailable', null, null)
      }
    }
    const url = new URL(path, this.origin)
    const query = queryString(options.query)
    if (query) url.search = query
    let response: Response
    try {
      response = await this.fetcher(url.toString(), {
        method,
        headers: {
          ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
          Accept: 'application/json',
          ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer'
      })
    } catch {
      if (options.signal?.aborted) throw new DOMException('Request aborted', 'AbortError')
      throw new NoirApiError('Noir API network request failed', null, null)
    }
    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new NoirApiError('Invalid Noir API response', response.status, null)
    }
    const envelope = record(payload) ? payload : null
    const code = safeCode(
      envelope?.code ??
        (record(envelope?.error) ? envelope.error.code : null) ??
        (record(envelope?.details) ? envelope.details.code : null)
    )
    if (!response.ok || !envelope || envelope.code !== 0 || !('data' in envelope)) {
      const userMessage =
        response.ok && code !== null && code !== 0 && code !== '0'
          ? readBusinessMessage(envelope?.message)
          : undefined
      throw new NoirApiError(messageFor(response.status, code), response.status, code, userMessage)
    }
    const data = envelope.data
    if (!options.validate(data)) {
      throw new NoirApiError('Invalid Noir API response data', response.status, code)
    }
    return data
  }

  get<T>(
    path: string,
    validate: (data: unknown) => data is T,
    query?: Query,
    signal?: AbortSignal
  ): Promise<T> {
    return this.request('GET', path, { validate, query, signal })
  }

  post<T>(
    path: string,
    body: unknown,
    validate: (data: unknown) => data is T,
    signal?: AbortSignal
  ): Promise<T> {
    return this.request('POST', path, { body, validate, signal })
  }

  patch<T>(
    path: string,
    body: unknown,
    validate: (data: unknown) => data is T,
    signal?: AbortSignal
  ): Promise<T> {
    return this.request('PATCH', path, { body, validate, signal })
  }

  delete<T>(
    path: string,
    validate: (data: unknown) => data is T,
    signal?: AbortSignal
  ): Promise<T> {
    return this.request('DELETE', path, { validate, signal })
  }

  /** Encode identifiers rather than allowing callers to interpolate raw path fragments. */
  static path(...parts: string[]): string {
    return `/v1/${parts.map(segment).join('/')}`
  }
}
