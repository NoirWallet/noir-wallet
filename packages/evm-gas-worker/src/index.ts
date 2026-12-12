import { MAX_GAS_RPC_BYTES } from './constants'
import { GasWorkerError } from './errors'
import { isRecord } from './hex'
import { validateGasRpcRequest, type ValidatedGasRpc } from './policy'
import { readBoundedBody } from './read-bounded-body'
import { forwardGasRpc, isPimlicoApiKey, type UpstreamDependencies } from './upstream'

interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

export interface Env {
  PIMLICO_API_KEY?: string
  ALLOWED_ORIGINS?: string
  /** Present only for `wrangler dev --env local`. Production config must not set this. */
  WORKER_ENV?: string
  /** Honored only when `WORKER_ENV` is `local`. Production config must not set this. */
  FAULT_INJECT?: string
  GAS_RATE_LIMITER: RateLimiter
  GAS_SEND_RATE_LIMITER: RateLimiter
}

const RPC_PATH = /^\/v1\/chains\/([1-9][0-9]{0,9})\/rpc$/

export async function handleEvmGasRequest(
  request: Request,
  env: Env,
  dependencies: UpstreamDependencies = {}
): Promise<Response> {
  const url = new URL(request.url)
  const apiKey = env.PIMLICO_API_KEY
  const local = env.WORKER_ENV === 'local'
  const allowlist = parseAllowedOrigins(env.ALLOWED_ORIGINS, local)
  if (!allowlist || !isPimlicoApiKey(apiKey)) {
    return finish(
      json({ code: 'unavailable', message: 'Service unavailable' }, 503, null),
      '-',
      env
    )
  }
  const originHeader = request.headers.get('origin')
  const origin = acceptedOrigin(originHeader, allowlist, local)
  if (request.method === 'OPTIONS') {
    if (!origin)
      return finish(
        json({ code: 'origin-rejected', message: 'Origin is not allowed' }, 403, null),
        'options',
        env
      )
    return finish(empty(204, origin), 'options', env)
  }
  if (url.pathname === '/v1/health') {
    if (request.method !== 'GET') {
      return finish(
        json({ code: 'method-not-allowed', message: 'Method not allowed' }, 405, origin),
        'health',
        env
      )
    }
    if (originHeader && !origin) {
      return finish(
        json({ code: 'origin-rejected', message: 'Origin is not allowed' }, 403, null),
        'health',
        env
      )
    }
    return finish(json({ ok: true }, 200, origin), 'health', env)
  }
  const chainMatch = RPC_PATH.exec(url.pathname)
  if (!chainMatch)
    return finish(json({ code: 'not-found', message: 'Not found' }, 404, origin), '-', env)
  if (!local && allowlist.length === 0) {
    return finish(
      json({ code: 'unavailable', message: 'Service unavailable' }, 503, null),
      '-',
      env
    )
  }
  if (!origin) {
    return finish(
      json({ code: 'origin-rejected', message: 'Origin is not allowed' }, 403, null),
      '-',
      env
    )
  }
  if (request.method !== 'POST') {
    return finish(
      json({ code: 'method-not-allowed', message: 'Method not allowed' }, 405, origin),
      '-',
      env
    )
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return finish(
      json(
        { code: 'invalid-request', message: 'Content-Type must be application/json' },
        415,
        origin
      ),
      '-',
      env
    )
  }

  let payload: unknown
  try {
    const bytes = await readBoundedBody(request, MAX_GAS_RPC_BYTES, () => {
      return new GasWorkerError(413, 'payload-too-large', 'Request body is too large')
    })
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
  } catch (error) {
    const failure =
      error instanceof GasWorkerError
        ? error
        : new GasWorkerError(400, 'invalid-request', 'Invalid request')
    return finish(errorResponse(failure, origin), '-', env)
  }
  if (Array.isArray(payload)) {
    return finish(
      json({ code: 'invalid-request', message: 'Batch requests are not supported' }, 400, origin),
      '-',
      env
    )
  }

  const peeked = isRecord(payload) && typeof payload.method === 'string' ? payload.method : '-'
  const limited = await enforceRateLimit(env, peeked, request, origin)
  if (limited) return finish(limited, safeMethod(peeked), env)

  let validated: ValidatedGasRpc
  try {
    validated = validateGasRpcRequest(chainMatch[1], payload)
  } catch (error) {
    const failure =
      error instanceof GasWorkerError
        ? error
        : new GasWorkerError(400, 'invalid-request', 'Invalid request')
    return finish(errorResponse(failure, origin), safeMethod(peeked), env)
  }

  try {
    await applyFault(env)
    const result = await forwardGasRpc(validated, apiKey, request.signal, dependencies)
    return finish(
      json({ jsonrpc: '2.0', id: validated.id, result }, 200, origin),
      validated.method,
      env
    )
  } catch (error) {
    const failure =
      error instanceof GasWorkerError
        ? error
        : new GasWorkerError(502, 'upstream-unavailable', 'Upstream request failed')
    return finish(errorResponse(failure, origin), validated.method, env)
  }
}

async function applyFault(env: Env): Promise<void> {
  if (env.WORKER_ENV !== 'local') return
  const fault = env.FAULT_INJECT?.trim()
  if (!fault) return
  if (fault === 'timeout')
    throw new GasWorkerError(504, 'upstream-timeout', 'Upstream request timed out')
  if (fault === '429')
    throw new GasWorkerError(429, 'upstream-rate-limited', 'Upstream rate limit exceeded', '3')
  if (fault === 'delay') await new Promise(resolve => setTimeout(resolve, 30))
}

async function enforceRateLimit(
  env: Env,
  method: string,
  request: Request,
  origin: string
): Promise<Response | null> {
  if (typeof env.GAS_RATE_LIMITER?.limit !== 'function') {
    return json({ code: 'unavailable', message: 'Service unavailable' }, 503, origin)
  }
  try {
    const key = await rateLimitKey(request)
    const general = await env.GAS_RATE_LIMITER.limit({ key })
    if (!general.success) return rateLimited(origin)
    if (method === 'eth_sendUserOperation') {
      if (typeof env.GAS_SEND_RATE_LIMITER?.limit !== 'function') {
        return json({ code: 'unavailable', message: 'Service unavailable' }, 503, origin)
      }
      const send = await env.GAS_SEND_RATE_LIMITER.limit({ key })
      if (!send.success) return rateLimited(origin)
    }
    return null
  } catch {
    return json({ code: 'unavailable', message: 'Service unavailable' }, 503, origin)
  }
}

function rateLimited(origin: string): Response {
  return json({ code: 'rate-limited', message: 'Rate limit exceeded' }, 429, origin, {
    'retry-after': '60'
  })
}

async function rateLimitKey(request: Request): Promise<string> {
  const clientIdentity = request.headers.get('CF-Connecting-IP')?.trim() || 'local-development'
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clientIdentity))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

function parseAllowedOrigins(value: string | undefined, local: boolean): string[] | null {
  if (!value?.trim()) return []
  const origins = value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
  if (origins.length > 16 || new Set(origins).size !== origins.length) return null
  for (const origin of origins) {
    if (origin === '*' || !isOriginAllowed(origin, local)) return null
  }
  return origins
}

function acceptedOrigin(
  originHeader: string | null,
  allowlist: readonly string[],
  local: boolean
): string | null {
  if (!originHeader) return null
  if (allowlist.includes(originHeader)) return originHeader
  if (local && isLocalDevelopmentOrigin(originHeader)) return originHeader
  return null
}

function isOriginAllowed(origin: string, local: boolean): boolean {
  if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return true
  return local && isLoopbackOrigin(origin)
}

/** Local wrangler accepts the extension and any loopback port without a fixed list. */
function isLocalDevelopmentOrigin(origin: string): boolean {
  return /^chrome-extension:\/\/[a-p]{32}$/.test(origin) || isLoopbackOrigin(origin)
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    return (
      url.origin === origin &&
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost') &&
      url.port.length > 0
    )
  } catch {
    return false
  }
}

function errorResponse(error: GasWorkerError, origin: string | null): Response {
  return json(
    { code: error.code, message: error.message },
    error.status,
    origin,
    error.retryAfter ? { 'retry-after': error.retryAfter } : undefined
  )
}

function json(
  body: unknown,
  status: number,
  origin: string | null,
  extra?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), { status, headers: headers(origin, extra) })
}

function empty(status: number, origin: string): Response {
  const responseHeaders = headers(origin)
  responseHeaders.set('access-control-max-age', '86400')
  return new Response(null, { status, headers: responseHeaders })
}

function headers(origin: string | null, extra?: Record<string, string>): Headers {
  const responseHeaders = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  })
  if (origin) {
    responseHeaders.set('access-control-allow-origin', origin)
    responseHeaders.set('access-control-allow-methods', 'GET, POST, OPTIONS')
    responseHeaders.set('access-control-allow-headers', 'content-type')
    responseHeaders.set('vary', 'origin')
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) responseHeaders.set(key, value)
  }
  responseHeaders.set('cache-control', 'no-store')
  return responseHeaders
}

function safeMethod(method: string): string {
  return /^[A-Za-z0-9_]{1,64}$/.test(method) ? method : '-'
}

async function finish(response: Response, method: string, env: Env): Promise<Response> {
  const sealed = await seal(response, env.PIMLICO_API_KEY ?? '')
  const category = await categoryOf(sealed)
  console.info(
    `[evm-gas-worker] method=${safeMethod(method)} status=${sealed.status} category=${category}`
  )
  return sealed
}

async function categoryOf(response: Response): Promise<string> {
  if (response.status === 204) return 'ok'
  const clone = response.clone()
  try {
    const payload = (await clone.json()) as { code?: unknown; result?: unknown; ok?: unknown }
    if (typeof payload.code === 'string' && /^[a-z0-9-]{1,64}$/.test(payload.code))
      return payload.code
    if ('result' in payload || payload.ok === true) return 'ok'
  } catch {
    return 'internal'
  }
  return 'internal'
}

async function seal(response: Response, secret: string): Promise<Response> {
  if (response.status === 204) return response
  const body = await response.text()
  const leaked =
    containsSecret(body, secret) ||
    [...response.headers.values()].some(value => containsSecret(value, secret))
  if (!leaked) return new Response(body, { status: response.status, headers: response.headers })
  const origin = response.headers.get('access-control-allow-origin')
  return json({ code: 'upstream-unavailable', message: 'Upstream request failed' }, 502, origin)
}

function containsSecret(value: string, secret: string): boolean {
  return (
    value.toLowerCase().includes('api.pimlico.io') || (secret.length > 0 && value.includes(secret))
  )
}

const evmGasWorker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleEvmGasRequest(request, env)
  }
} satisfies ExportedHandler<Env>

export default evmGasWorker
