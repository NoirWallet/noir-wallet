import { UpstreamError, withDeadline } from './upstream'
import { isGroupCursor, readHistoryGroups } from './history-groups'

export const MAX_REQUEST_CHAINS = 16
export const HISTORY_PAGE_SIZE = { transactions: 200, transfers: 2_000 } as const
const MAX_CURSOR_LENGTH = 1_024
const REQUEST_FIELDS = new Set(['kind', 'chainIds', 'address', 'fromBlock', 'cursor'])

export type ChainId = `eip155:${number}`
export type HistoryKind = keyof typeof HISTORY_PAGE_SIZE

interface HistoryItem {
  readonly chainId: ChainId
  readonly transactionHash: string
  readonly blockHeight: number
  readonly from: string
  readonly timestamp: number
}

export interface HistoryTransaction extends HistoryItem {
  readonly to?: string
  readonly blockHash: string
  readonly valueRaw: string
  readonly gasPriceRaw: string
  readonly gasUsed: string
  readonly nonce: string
  readonly failed: boolean
  readonly input: string
}

export interface HistoryTransfer extends HistoryItem {
  readonly to: string
  readonly contractAddress: string
  readonly amountRaw: string
  readonly symbol?: string
  readonly decimals?: number
  readonly logIndex?: number
}

export interface HistoryQuery {
  readonly chainIds: readonly ChainId[]
  readonly address: string
  readonly fromBlock?: number
  readonly pageToken?: string
  readonly pageSize?: number
}

export interface HistoryPage<Item extends HistoryItem> {
  readonly items: Item[]
  readonly nextPageToken?: string
  readonly failedChainIds?: readonly ChainId[]
}

export interface HistoryProvider {
  readonly cursorPrefix: `${string}:`
  readonly chainIds: readonly ChainId[]
  readonly singleChainOnly?: boolean
  readonly maxBatchChains?: number
  readonly isPageToken: (token: unknown) => token is string
  readonly transactions?: (
    query: HistoryQuery,
    signal: AbortSignal
  ) => Promise<HistoryPage<HistoryTransaction>>
  readonly transfers: (
    query: HistoryQuery,
    signal: AbortSignal
  ) => Promise<HistoryPage<HistoryTransfer>>
}

interface HistoryRoute {
  readonly providers: readonly HistoryProvider[]
  readonly kind: HistoryKind
  readonly query: HistoryQuery
}

interface HistoryRequest extends HistoryRoute {
  readonly groups?: { size: number; cursor?: string }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isEvmAddress(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)
}

function isChainId(value: unknown): value is ChainId {
  return typeof value === 'string' && /^eip155:[1-9][0-9]*$/.test(value)
}

function route(
  providers: readonly HistoryProvider[],
  kind: HistoryKind,
  query: HistoryQuery,
  cursor?: string
): HistoryRoute | null {
  const eligible = providers.filter(
    candidate =>
      (!candidate.singleChainOnly || query.chainIds.length === 1) &&
      query.chainIds.every(chainId => candidate.chainIds.includes(chainId))
  )
  if (cursor === undefined) return { providers: eligible, kind, query }
  const provider = eligible.find(candidate => cursor.startsWith(candidate.cursorPrefix))
  if (!provider) return null
  const pageToken = cursor.slice(provider.cursorPrefix.length)
  if (!provider.isPageToken(pageToken)) return null
  return { providers: [provider], kind, query: { ...query, pageToken } }
}

export function parseHistoryRequest(
  value: unknown,
  configured: readonly HistoryProvider[],
  knownChains: readonly ChainId[]
): HistoryRequest | null {
  if (!isRecord(value) || Object.keys(value).some(key => !REQUEST_FIELDS.has(key))) return null
  const { kind, chainIds, address, fromBlock, cursor } = value
  if (
    (kind !== 'transactions' && kind !== 'transfers') ||
    !Array.isArray(chainIds) ||
    chainIds.length === 0 ||
    chainIds.length > MAX_REQUEST_CHAINS ||
    !chainIds.every(isChainId) ||
    !chainIds.every(
      chainId =>
        knownChains.includes(chainId) ||
        configured.some(provider => provider.chainIds.includes(chainId))
    ) ||
    new Set(chainIds).size !== chainIds.length ||
    !isEvmAddress(address) ||
    (fromBlock !== undefined &&
      (typeof fromBlock !== 'number' || !Number.isSafeInteger(fromBlock) || fromBlock < 0)) ||
    (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH))
  ) {
    return null
  }
  const providers = configured.filter(provider => provider[kind])
  const query = { chainIds, address: address.toLowerCase(), fromBlock }
  if (chainIds.length === 1 || (cursor !== undefined && !isGroupCursor(cursor))) {
    return route(providers, kind, query, cursor)
  }
  const size = providers.find(provider => provider.maxBatchChains)?.maxBatchChains ?? 1
  const hasExplorer = providers.some(
    provider =>
      provider.singleChainOnly && chainIds.some(chain => provider.chainIds.includes(chain))
  )
  if (!hasExplorer && chainIds.length <= size) return cursor ? null : route(providers, kind, query)
  return { kind, query, providers, groups: { size, cursor } }
}

async function readProviderPage(
  provider: HistoryProvider,
  { kind, query }: HistoryRoute,
  signal: AbortSignal
) {
  const read = provider[kind]
  if (!read) throw new UpstreamError(503, 'History provider unavailable')
  const { items, nextPageToken, failedChainIds } = await read(query, signal)
  const nextCursor = nextPageToken === undefined ? undefined : provider.cursorPrefix + nextPageToken
  if (nextPageToken !== undefined && !provider.isPageToken(nextPageToken)) {
    throw new Error('Invalid history page token')
  }
  if (nextCursor && nextCursor.length > MAX_CURSOR_LENGTH) throw new Error('Invalid history cursor')
  return {
    version: 1,
    items: items.sort((left, right) => right.timestamp - left.timestamp),
    ...(nextCursor && { nextCursor }),
    ...(failedChainIds?.length && { failedChainIds })
  }
}

async function readRoute(request: HistoryRoute, signal: AbortSignal) {
  const { providers, kind } = request
  if (!providers.length) throw new UpstreamError(503, 'No history provider configured')
  if (providers.length === 1) return readProviderPage(providers[0], request, signal)

  const timeout = kind === 'transfers' ? 23_000 : 15_000
  return withDeadline(signal, timeout, async active => {
    const cutoff = Date.now() + timeout - Math.min(3_000, Math.floor(timeout / providers.length))
    for (const provider of providers.slice(0, -1)) {
      const remaining = cutoff - Date.now()
      if (remaining <= 0) break
      try {
        return await withDeadline(active, remaining, attempt =>
          readProviderPage(provider, request, attempt)
        )
      } catch (error) {
        if (active.aborted) throw error
      }
    }
    return readProviderPage(providers[providers.length - 1], request, active)
  })
}

export async function readHistoryPage(
  request: HistoryRequest,
  signal: AbortSignal,
  origin: string
) {
  const { groups, query, kind, providers } = request
  if (!groups) return readRoute(request, signal)
  let failure: unknown
  let completed = false
  const explorers = providers.filter(provider => provider.singleChainOnly)
  const batches = providers.filter(provider => !provider.singleChainOnly)
  const { pages, nextCursor } = await readHistoryGroups(
    {
      origin,
      scope: ['v1', kind, query.address, query.fromBlock],
      chains: query.chainIds,
      groupSize: groups.size,
      pageSize: HISTORY_PAGE_SIZE[kind],
      cursor: groups.cursor
    },
    signal,
    async (chainIds, pageSize, cursor, active) => {
      const batch = route(
        cursor ? providers : batches,
        kind,
        { ...query, chainIds, pageSize },
        cursor
      )
      try {
        if (!batch) throw new UpstreamError(503, 'History provider unavailable')
        const page = await readRoute(batch, active)
        if (page.failedChainIds?.length === chainIds.length)
          throw new UpstreamError(502, 'Invalid batch history')
        completed = true
        return page
      } catch (error) {
        if (active.aborted) throw error
        failure ??= error
        return { items: [], failedChainIds: chainIds }
      }
    },
    async (chainId, pageSize, active) => {
      const single = route(explorers, kind, { ...query, chainIds: [chainId], pageSize })
      if (!single?.providers.length) return
      try {
        const page = await readRoute(single, active)
        completed = true
        return page
      } catch (error) {
        failure ??= error
      }
    }
  )
  if (!completed) throw failure
  const items = pages.flatMap<HistoryTransaction | HistoryTransfer>(page => page.items)
  const failedChainIds = pages.flatMap(page => page.failedChainIds ?? [])
  return {
    version: 1,
    items: items.sort((left, right) => right.timestamp - left.timestamp),
    ...(nextCursor && { nextCursor }),
    ...(failedChainIds.length && { failedChainIds })
  }
}
