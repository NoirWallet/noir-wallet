import {
  isRecord,
  type ChainId,
  type HistoryProvider,
  type HistoryQuery,
  type HistoryTransfer
} from './history'
import {
  InvalidHistoryItem,
  address,
  decimal,
  hash,
  safeNumber,
  tokenMetadata,
  transferFields
} from './history-fields'
import { readBoundedBody } from './read-bounded-body'
import { retryAfterMs, UpstreamError, withDeadline } from './upstream'

const NETWORKS = new Map<ChainId, { domain: string; limit: number }>([
  ['eip155:56', { domain: 'bsc', limit: 50 }],
  ['eip155:8453', { domain: 'base-mainnet', limit: 400 }]
])

function isPageToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_+/-]+={0,2}$/.test(value)
}

function transfer(raw: unknown, domain: string, query: HistoryQuery): HistoryTransfer {
  if (
    !isRecord(raw) ||
    raw.network !== domain ||
    raw.type !== 'fungible' ||
    !isRecord(raw.asset) ||
    (raw.asset.standard != null && raw.asset.standard !== 'erc20') ||
    !isRecord(raw.amount) ||
    !isRecord(raw.tx) ||
    !isRecord(raw.block) ||
    typeof raw.block.timestamp !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(raw.block.timestamp)
  ) {
    throw new InvalidHistoryItem()
  }
  const from = address(raw.from)
  const to = address(raw.to)
  const blockHeight = safeNumber(raw.block.height)
  if ((from !== query.address && to !== query.address) || blockHeight < (query.fromBlock ?? 0)) {
    throw new InvalidHistoryItem()
  }
  return {
    chainId: query.chainIds[0],
    transactionHash: hash(raw.tx.hash),
    blockHeight,
    from,
    to,
    timestamp: safeNumber(Date.parse(raw.block.timestamp)),
    amountRaw: decimal(raw.amount.raw),
    ...transferFields(
      raw.asset.address,
      isRecord(raw.position) ? raw.position.logIndex : undefined
    ),
    ...tokenMetadata(raw.asset.symbol, raw.asset.decimals ?? raw.amount.decimals)
  }
}

function parsePage(body: unknown, domain: string, limit: number, query: HistoryQuery) {
  if (
    !isRecord(body) ||
    body.jsonrpc !== '2.0' ||
    body.id !== 1 ||
    body.error != null ||
    !isRecord(body.result) ||
    !Array.isArray(body.result.data) ||
    body.result.data.length > limit ||
    !isRecord(body.result.page)
  ) {
    throw new UpstreamError(502, 'Invalid QuickNode history response')
  }
  const cursor = body.result.page.cursor
  if (cursor !== null && (!isPageToken(cursor) || cursor === query.pageToken)) {
    throw new UpstreamError(502, 'Invalid QuickNode cursor')
  }
  return {
    items: body.result.data.map(row => transfer(row, domain, query)),
    nextPageToken: cursor ?? undefined
  }
}

function createProvider(name: string, token: string): HistoryProvider {
  const cooldowns = new Map<ChainId, number>()
  return {
    cursorPrefix: 'q:',
    chainIds: [...NETWORKS.keys()],
    singleChainOnly: true,
    preferBeforeBatch: true,
    isPageToken,
    transfers(query, signal) {
      const chainId = query.chainIds[0]
      const network = NETWORKS.get(chainId)
      if (!network) throw new UpstreamError(503, 'Unsupported QuickNode chain')
      const delay = (cooldowns.get(chainId) ?? 0) - Date.now()
      if (delay > 0) throw new UpstreamError(429, 'QuickNode unavailable', Math.ceil(delay / 1000))
      const limit = Math.min(network.limit, query.pageSize ?? network.limit)
      return withDeadline(signal, 10_000, async active => {
        const response = await fetch(`https://${name}.${network.domain}.quiknode.pro/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-token': token },
          redirect: 'manual',
          signal: active,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'qn_getAssetTransfers',
            params: {
              accounts: [query.address],
              direction: 'any',
              filter: {
                types: ['fungible'],
                blocks: query.fromBlock === undefined ? undefined : { gte: query.fromBlock }
              },
              limit,
              cursor: query.pageToken
            }
          })
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => {})
          if ([401, 402, 403, 429].includes(response.status)) {
            const retry = retryAfterMs(response.headers.get('retry-after'))
            cooldowns.set(chainId, Date.now() + retry)
            throw new UpstreamError(429, 'QuickNode unavailable', Math.ceil(retry / 1000))
          }
          throw new UpstreamError(502, 'QuickNode request failed')
        }
        const bytes = await readBoundedBody(
          response,
          2 * 1024 * 1024,
          () => new UpstreamError(502, 'QuickNode response too large')
        )
        return parsePage(JSON.parse(new TextDecoder().decode(bytes)), network.domain, limit, query)
      })
    }
  }
}

let current: { name: string; token: string; provider: HistoryProvider } | undefined

export function getQuickNodeHistoryProvider(endpoint: unknown, secret: unknown) {
  if (typeof endpoint !== 'string' || typeof secret !== 'string') return undefined
  const name = endpoint.trim()
  const token = secret.trim()
  if (!/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(name) || !/^[A-Za-z0-9_-]{16,256}$/.test(token)) {
    return undefined
  }
  if (current?.name !== name || current.token !== token) {
    current = { name, token, provider: createProvider(name, token) }
  }
  return current.provider
}
