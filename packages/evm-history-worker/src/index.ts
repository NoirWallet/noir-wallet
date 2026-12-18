import { getAnkrClient, type AnkrClient } from './ankr-client'
import { getBlockscoutHistoryProvider, getEtherscanHistoryProvider } from './explorer-history'
import { getQuickNodeHistoryProvider } from './quicknode-history'
import { UpstreamError, withDeadline } from './upstream'
import {
  ANKR_HISTORY_CHAIN_IDS,
  CHAIN_ID_TO_ANKR,
  MAX_PAGE_TOKEN_LENGTH,
  createAnkrHistoryProvider,
  isAnkrPageToken,
  readAnkrRpcHistory
} from './ankr-history'
import { BaseAcrossReceiptIndex } from './base-across-receipts'
import {
  HISTORY_PAGE_SIZE,
  MAX_REQUEST_CHAINS,
  isEvmAddress,
  isRecord,
  parseHistoryRequest,
  readHistoryPage
} from './history'
import { balanceMetadata } from './history-fields'
import { readBoundedBody } from './read-bounded-body'

export { BaseAcrossReceiptIndex }

interface Env {
  ANKR_API_KEYS?: string
  BLOCKSCOUT_API_KEY?: string
  ETHERSCAN_API_KEY?: string
  ETHERSCAN_PAID_CHAINS?: string
  QUICKNODE_ENDPOINT_NAME?: string
  QUICKNODE_AUTH_TOKEN?: string
  ALLOWED_ORIGIN: string
  ANKR_BURST_RATE_LIMITER: RateLimit
  HISTORY_RATE_LIMITER: RateLimit
  BASE_ACROSS_RECEIPTS: DurableObjectNamespace
}

const ANKR_TO_CHAIN_ID = Object.freeze(
  Object.fromEntries(
    Object.entries(CHAIN_ID_TO_ANKR).map(([chainId, blockchain]) => [blockchain, chainId])
  )
) as Readonly<Record<string, string>>

const MAX_REQUEST_BYTES = 16 * 1024
const MAX_DISCOVERED_TOKEN_COUNT = 512
const MAX_TOKEN_ICON_BYTES = 256 * 1024
const TOKEN_ICON_TIMEOUT_MS = 10_000
const TRUSTED_TOKEN_ICON_HOSTS = new Set(['assets.zknoir.com'])
function corsHeaders(allowedOrigin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400'
  }
}

function jsonResponse(data: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors }
  })
}

function upstreamErrorHeaders(
  error: unknown,
  cors: Record<string, string>
): Record<string, string> {
  return error instanceof UpstreamError && error.retryAfterSeconds !== undefined
    ? { ...cors, 'Retry-After': String(error.retryAfterSeconds) }
    : cors
}

async function rateLimitKey(request: Request): Promise<string> {
  // Cloudflare overwrites this header at the edge. Hash it before using it as a stable counter key.
  const clientIdentity = request.headers.get('CF-Connecting-IP')?.trim() || 'local-development'
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clientIdentity))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function ankrRateLimitRetryAfter(request: Request, env: Env): Promise<string | undefined> {
  if (typeof env.ANKR_BURST_RATE_LIMITER?.limit !== 'function') {
    throw new UpstreamError(503, 'Ankr rate limiter unavailable')
  }

  const key = await rateLimitKey(request)
  const burst = await env.ANKR_BURST_RATE_LIMITER.limit({ key })
  if (!burst.success) return '10'

  const sustained = await env.HISTORY_RATE_LIMITER.limit({ key })
  if (!sustained.success) return '60'
}

async function limitedJsonResponse(
  request: Request,
  env: Env,
  cors: Record<string, string>,
  route: 'history' | 'balances',
  read: () => Promise<unknown>
): Promise<Response> {
  try {
    const retryAfter = await ankrRateLimitRetryAfter(request, env)
    if (retryAfter) {
      return jsonResponse({ error: 'Rate limit exceeded' }, 429, {
        ...cors,
        'Retry-After': retryAfter
      })
    }
    return jsonResponse(await read(), 200, cors)
  } catch (error) {
    const status = error instanceof UpstreamError ? error.status : 502
    const reason = error instanceof UpstreamError ? error.message : 'internal-error'
    console.error(`[evm-history-proxy] ${route} status=${status} reason=${reason}`)
    return jsonResponse(
      { error: 'Upstream unavailable' },
      status,
      upstreamErrorHeaders(error, cors)
    )
  }
}

type HistoryMethod = 'ankr_getTransactionsByAddress' | 'ankr_getTokenTransfers'
type RpcId = number | string | null

interface HistoryRpcRequest {
  readonly id: number | string
  readonly method: HistoryMethod
  readonly params: Record<string, unknown>
  readonly blockchains: ReadonlySet<string>
}

class RpcRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly status: number,
    readonly id: RpcId = null
  ) {
    super(message)
  }
}

function rpcErrorResponse(
  id: RpcId,
  code: number,
  message: string,
  status: number,
  cors: Record<string, string>,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...cors,
      ...extraHeaders
    }
  })
}

async function readJsonBody(request: Request): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    throw new RpcRequestError(-32600, 'Content-Type must be application/json', 415)
  }
  if (!request.body) throw new RpcRequestError(-32600, 'Invalid request', 400)
  const bytes = await readBoundedBody(
    request,
    MAX_REQUEST_BYTES,
    () => new RpcRequestError(-32600, 'Request body is too large', 413)
  )
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
  } catch {
    throw new RpcRequestError(-32700, 'Parse error', 400)
  }
}

function parseHistoryRpcRequest(value: unknown): HistoryRpcRequest {
  const id: RpcId =
    isRecord(value) &&
    (typeof value.id === 'string'
      ? value.id.length <= 128
      : typeof value.id === 'number' && Number.isSafeInteger(value.id))
      ? (value.id as number | string)
      : null
  if (
    !isRecord(value) ||
    value.jsonrpc !== '2.0' ||
    id === null ||
    typeof value.method !== 'string'
  ) {
    throw new RpcRequestError(-32600, 'Invalid request', 400, id)
  }
  if (
    value.method !== 'ankr_getTransactionsByAddress' &&
    value.method !== 'ankr_getTokenTransfers'
  ) {
    throw new RpcRequestError(-32601, 'Method not found', 400, id)
  }
  if (!isRecord(value.params)) throw new RpcRequestError(-32602, 'Invalid params', 400, id)
  const params = value.params
  const blockchains = params.blockchain
  const maxPageSize =
    value.method === 'ankr_getTransactionsByAddress'
      ? HISTORY_PAGE_SIZE.transactions
      : HISTORY_PAGE_SIZE.transfers
  if (
    !Array.isArray(blockchains) ||
    blockchains.length < 1 ||
    blockchains.length > MAX_REQUEST_CHAINS ||
    blockchains.some(
      chain => typeof chain !== 'string' || !Object.hasOwn(ANKR_TO_CHAIN_ID, chain)
    ) ||
    new Set(blockchains).size !== blockchains.length ||
    (value.method === 'ankr_getTransactionsByAddress'
      ? !isEvmAddress(params.address)
      : !Array.isArray(params.address) ||
        params.address.length < 1 ||
        params.address.length > 2 ||
        params.address.some(address => !isEvmAddress(address))) ||
    (params.pageSize !== undefined &&
      (!Number.isSafeInteger(params.pageSize) ||
        (params.pageSize as number) < 1 ||
        (params.pageSize as number) > maxPageSize)) ||
    (params.descOrder !== undefined && typeof params.descOrder !== 'boolean') ||
    (params.fromBlock !== undefined &&
      (!Number.isSafeInteger(params.fromBlock) || (params.fromBlock as number) < 0)) ||
    (params.pageToken !== undefined && !isAnkrPageToken(params.pageToken)) ||
    Object.keys(params).some(
      key =>
        !['blockchain', 'address', 'pageSize', 'descOrder', 'fromBlock', 'pageToken'].includes(key)
    )
  ) {
    throw new RpcRequestError(-32602, 'Invalid params', 400, id)
  }
  return {
    id,
    method: value.method,
    params,
    blockchains: new Set(blockchains as string[])
  }
}

interface AnkrAccountAsset {
  balanceRawInteger: string
  blockchain: string
  contractAddress?: string
  tokenDecimals?: unknown
  tokenName?: unknown
  tokenSymbol?: unknown
  tokenType: string
  thumbnail?: string
}

function isAnkrAccountAsset(value: unknown): value is AnkrAccountAsset {
  return (
    isRecord(value) &&
    typeof value.balanceRawInteger === 'string' &&
    typeof value.blockchain === 'string' &&
    typeof value.tokenType === 'string' &&
    (value.contractAddress === undefined || typeof value.contractAddress === 'string') &&
    (value.thumbnail === undefined || typeof value.thumbnail === 'string')
  )
}

function parseTrustedTokenIconSource(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2_048) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (
    url.protocol !== 'https:' ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0 ||
    !TRUSTED_TOKEN_ICON_HOSTS.has(url.hostname)
  ) {
    return null
  }
  return url
}

function proxiedTokenIconUrl(value: unknown, publicOrigin: string): string | undefined {
  const source = parseTrustedTokenIconSource(value)
  if (!source) return undefined
  const proxy = new URL('/token-icon', publicOrigin)
  proxy.searchParams.set('source', source.toString())
  return proxy.href.length <= 2_048 ? proxy.href : undefined
}

async function proxyTokenIcon(
  source: URL,
  cors: Record<string, string>,
  signal: AbortSignal
): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), TOKEN_ICON_TIMEOUT_MS)
  try {
    const response = await fetch(source, {
      headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/svg+xml' },
      redirect: 'manual',
      signal: AbortSignal.any([signal, controller.signal])
    })
    if (!response.ok) throw new UpstreamError(502, 'Token icon upstream unavailable')
    const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim() ?? ''
    if (
      !['image/avif', 'image/webp', 'image/png', 'image/jpeg', 'image/svg+xml'].includes(
        contentType
      )
    ) {
      throw new UpstreamError(502, 'Invalid token icon content type')
    }
    const bytes = await readBoundedBody(
      response,
      MAX_TOKEN_ICON_BYTES,
      () => new UpstreamError(502, 'Token icon is too large')
    )
    if (bytes.byteLength === 0) throw new UpstreamError(502, 'Token icon is empty')
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Content-Type-Options': 'nosniff',
        ...cors
      }
    })
  } finally {
    clearTimeout(timeout)
  }
}

function mapDetectedToken(asset: AnkrAccountAsset, publicOrigin: string) {
  const chainId = ANKR_TO_CHAIN_ID[asset.blockchain]
  const contractAddress = asset.contractAddress?.toLowerCase()
  if (
    !chainId ||
    !contractAddress ||
    !/^0x[0-9a-f]{40}$/.test(contractAddress) ||
    /^0x0{40}$/.test(contractAddress) ||
    !/^(0|[1-9][0-9]{0,127})$/.test(asset.balanceRawInteger) ||
    asset.balanceRawInteger === '0' ||
    asset.tokenType.toUpperCase() !== 'ERC20'
  ) {
    return null
  }
  const metadata = balanceMetadata(asset.tokenName, asset.tokenSymbol, asset.tokenDecimals)
  if (!metadata) return null
  const iconUrl = proxiedTokenIconUrl(asset.thumbnail, publicOrigin)
  return {
    chainId: `eip155:${chainId}`,
    contractAddress,
    balanceRawInteger: asset.balanceRawInteger,
    metadata: {
      ...metadata,
      ...(iconUrl ? { iconUrl } : {})
    }
  }
}

type DetectedToken = NonNullable<ReturnType<typeof mapDetectedToken>>

function assertUniqueBalances(detected: DetectedToken[]) {
  if (
    new Set(detected.map(asset => `${asset.chainId}/${asset.contractAddress}`)).size !==
    detected.length
  ) {
    throw new UpstreamError(502, 'Duplicate token balances')
  }
}

function discoveryResult(detected: DetectedToken[], partial = false) {
  return {
    version: 1,
    assets: detected.slice(0, MAX_DISCOVERED_TOKEN_COUNT),
    partial: detected.length > MAX_DISCOVERED_TOKEN_COUNT || partial
  }
}

async function handleAccountBalances(
  chainIds: readonly string[],
  address: string,
  client: AnkrClient | undefined,
  explorer: ReturnType<typeof getBlockscoutHistoryProvider>,
  publicOrigin: string,
  signal: AbortSignal
): Promise<unknown> {
  const preferred = chainIds.filter(id =>
    explorer?.chainIds.some(chain => chain === `eip155:${id}`)
  )
  const pending = new Set(chainIds.filter(id => CHAIN_ID_TO_ANKR[id] || preferred.includes(id)))
  if (!client && pending.size > preferred.length) {
    throw new UpstreamError(503, 'Balance provider unavailable')
  }
  const detected: DetectedToken[] = []
  if (explorer && preferred.length) {
    const results = await Promise.allSettled(
      preferred.map(async network => {
        const tokens = await withDeadline(signal, 8_000, active =>
          explorer.tokenList(network, address, active)
        )
        assertUniqueBalances(tokens)
        return tokens
      })
    )
    if (signal.aborted) throw new UpstreamError(499, 'Request cancelled')
    for (const [index, result] of results.entries()) {
      const network = preferred[index]
      if (result.status === 'rejected') {
        if (!client || !CHAIN_ID_TO_ANKR[network]) throw result.reason
        continue
      }
      detected.push(...result.value)
      pending.delete(network)
    }
  }
  if (!pending.size || detected.length > MAX_DISCOVERED_TOKEN_COUNT) {
    return discoveryResult(detected)
  }
  const blockchains = Array.from(pending, id => CHAIN_ID_TO_ANKR[id])
  if (!client || blockchains.some(chain => !chain)) {
    throw new UpstreamError(503, 'Balance provider unavailable')
  }
  const result = await client.request(
    'ankr_getAccountBalance',
    {
      blockchain: blockchains,
      walletAddress: address,
      onlyWhitelisted: false,
      pageSize: MAX_DISCOVERED_TOKEN_COUNT
    },
    signal
  )
  if (
    !isRecord(result) ||
    !Array.isArray(result.assets) ||
    !result.assets.every(isAnkrAccountAsset) ||
    (result.nextPageToken !== undefined &&
      (typeof result.nextPageToken !== 'string' ||
        result.nextPageToken.length > MAX_PAGE_TOKEN_LENGTH))
  ) {
    throw new UpstreamError(502, 'Ankr returned invalid balance data')
  }
  const assets = result.assets
  const expected = new Set(blockchains)
  if (assets.some(asset => !expected.has(asset.blockchain))) {
    throw new UpstreamError(502, 'Ankr returned balances for another blockchain')
  }
  const fallback = assets
    .map(asset => mapDetectedToken(asset, publicOrigin))
    .filter(asset => asset !== null)
  assertUniqueBalances(fallback)
  return discoveryResult([...detected, ...fallback], Boolean(result.nextPageToken))
}

export const evmHistoryWorker = {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const index = env.BASE_ACROSS_RECEIPTS.get(env.BASE_ACROSS_RECEIPTS.idFromName('base-mainnet'))
    const response = await index.fetch('https://base-across.internal/advance', { method: 'POST' })
    if (!response.ok) throw new Error('Base Across receipt scan failed')
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(env.ALLOWED_ORIGIN)

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors })
    }

    if (request.method !== 'GET' && request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405, cors)
    }

    const url = new URL(request.url)
    const isHistoryRpc = request.method === 'POST' && url.pathname === '/'

    if (!env.ALLOWED_ORIGIN || typeof env.HISTORY_RATE_LIMITER?.limit !== 'function') {
      return isHistoryRpc
        ? rpcErrorResponse(null, -32000, 'Service unavailable', 503, cors)
        : jsonResponse({ error: 'Service unavailable' }, 503, cors)
    }

    if (url.pathname === '/base-across-receipts') {
      if (request.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405, cors)
      const address = url.searchParams.get('address')
      if (!isEvmAddress(address)) return jsonResponse({ error: 'Invalid address' }, 400, cors)
      try {
        const { success } = await env.HISTORY_RATE_LIMITER.limit({
          key: await rateLimitKey(request)
        })
        if (!success) {
          return jsonResponse({ error: 'Rate limit exceeded' }, 429, {
            ...cors,
            'Retry-After': '60'
          })
        }
        const index = env.BASE_ACROSS_RECEIPTS.get(
          env.BASE_ACROSS_RECEIPTS.idFromName('base-mainnet')
        )
        const query = new URLSearchParams({ address: address.toLowerCase(), limit: '200' })
        const result = await index.fetch(`https://base-across.internal/receipts?${query}`)
        if (!result.ok) throw new Error('Base receipt index unavailable')
        return jsonResponse(await result.json(), 200, cors)
      } catch {
        return jsonResponse({ error: 'Base receipt index unavailable' }, 503, cors)
      }
    }

    const client = getAnkrClient(env.ANKR_API_KEYS)
    const isCapabilities = url.pathname === '/v1/history/capabilities'
    const isHealth = url.pathname === '/health'
    if (isCapabilities || isHealth || url.pathname === '/v1/history') {
      if (request.method !== (isCapabilities || isHealth ? 'GET' : 'POST')) {
        return jsonResponse({ error: 'Method not allowed' }, 405, cors)
      }
      if (!isHealth && url.search) return jsonResponse({ error: 'Invalid request' }, 400, cors)
      const providers = [
        getBlockscoutHistoryProvider(env.BLOCKSCOUT_API_KEY),
        getQuickNodeHistoryProvider(env.QUICKNODE_ENDPOINT_NAME, env.QUICKNODE_AUTH_TOKEN),
        getEtherscanHistoryProvider(env.ETHERSCAN_API_KEY, env.ETHERSCAN_PAID_CHAINS === 'true'),
        client && createAnkrHistoryProvider(client)
      ].filter(provider => provider !== undefined)
      if (!providers.length) return jsonResponse({ error: 'Service unavailable' }, 503, cors)
      if (isHealth || isCapabilities) {
        const complete = providers.filter(provider => provider.transactions)
        const chainIds = [...new Set(complete.flatMap(provider => provider.chainIds))]
        if (!chainIds.length || chainIds.length > MAX_REQUEST_CHAINS) {
          return jsonResponse({ error: 'Service unavailable' }, 503, cors)
        }
        if (isHealth) return jsonResponse({ ok: true }, 200, cors)
        return jsonResponse({ version: 1, chainIds }, 200, {
          ...cors,
          'Cache-Control': 'public, max-age=300'
        })
      }

      let body: unknown
      try {
        body = await readJsonBody(request)
      } catch (error) {
        const status = error instanceof RpcRequestError ? error.status : 400
        return jsonResponse({ error: 'Invalid request' }, status, cors)
      }
      const history = parseHistoryRequest(body, providers, ANKR_HISTORY_CHAIN_IDS)
      if (!history) return jsonResponse({ error: 'Invalid request' }, 400, cors)
      return limitedJsonResponse(request, env, cors, 'history', () =>
        readHistoryPage(history, request.signal, url.origin)
      )
    }

    if (url.pathname === '/token-icon') {
      if (request.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405, cors)
      const source = parseTrustedTokenIconSource(url.searchParams.get('source'))
      if (!source) return jsonResponse({ error: 'Invalid token icon source' }, 400, cors)
      try {
        return await proxyTokenIcon(source, cors, request.signal)
      } catch (error) {
        return jsonResponse(
          { error: 'Token icon unavailable' },
          error instanceof UpstreamError ? error.status : 502,
          cors
        )
      }
    }

    if (url.pathname === '/balances') {
      if (request.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405, cors)
      const explorer = getBlockscoutHistoryProvider(env.BLOCKSCOUT_API_KEY)
      if (!client && !explorer) return jsonResponse({ error: 'Service unavailable' }, 503, cors)
      const address = url.searchParams.get('address')
      const chainIds = (url.searchParams.get('chainIds') ?? '').split(',').filter(Boolean)
      if (!isEvmAddress(address)) {
        return jsonResponse({ error: 'Invalid address' }, 400, cors)
      }
      if (
        chainIds.length === 0 ||
        chainIds.length > MAX_REQUEST_CHAINS ||
        new Set(chainIds).size !== chainIds.length ||
        chainIds.some(chainId => !/^\d+$/.test(chainId))
      ) {
        return jsonResponse({ error: 'Invalid chain IDs' }, 400, cors)
      }
      return limitedJsonResponse(request, env, cors, 'balances', () =>
        handleAccountBalances(
          chainIds,
          address.toLowerCase(),
          client,
          explorer,
          url.origin,
          request.signal
        )
      )
    }

    if (url.pathname !== '/') return jsonResponse({ error: 'Not found' }, 404, cors)
    if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors)
    if (!client) return rpcErrorResponse(null, -32000, 'Service unavailable', 503, cors)

    let rpcRequest: HistoryRpcRequest
    try {
      rpcRequest = parseHistoryRpcRequest(await readJsonBody(request))
    } catch (error) {
      if (error instanceof RpcRequestError) {
        return rpcErrorResponse(error.id, error.code, error.message, error.status, cors)
      }
      return rpcErrorResponse(null, -32600, 'Invalid request', 400, cors)
    }

    try {
      const retryAfter = await ankrRateLimitRetryAfter(request, env)
      if (retryAfter) {
        return rpcErrorResponse(rpcRequest.id, -32001, 'Rate limit exceeded', 429, cors, {
          'Retry-After': retryAfter
        })
      }
      const result = await readAnkrRpcHistory(client, rpcRequest, request.signal, url.origin)
      return jsonResponse({ jsonrpc: '2.0', id: rpcRequest.id, result }, 200, cors)
    } catch (error) {
      console.error(
        `[evm-history-proxy] ${rpcRequest.method} status=${error instanceof UpstreamError ? error.status : 502} reason=${error instanceof UpstreamError ? error.message : 'internal-error'}`
      )
      return rpcErrorResponse(
        rpcRequest.id,
        -32000,
        'Upstream unavailable',
        error instanceof UpstreamError ? error.status : 502,
        upstreamErrorHeaders(error, cors)
      )
    }
  }
} satisfies ExportedHandler<Env>

export default evmHistoryWorker
