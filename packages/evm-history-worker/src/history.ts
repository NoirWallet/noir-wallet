import { UpstreamError, withDeadline } from './upstream'
import {
  isGroupCursor,
  MULTICHAIN_TIMEOUT_MS,
  readHistoryGroups,
  SPLIT_CONCURRENCY
} from './history-groups'

export const MAX_REQUEST_CHAINS = 16
export const HISTORY_PAGE_SIZE = { transactions: 200, transfers: 2_000 } as const
const MAX_CURSOR_LENGTH = 1_024
const BATCH_TIMEOUT_MS = 12_000
const SPLIT_CURSOR = 'm:'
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
  readonly preferBeforeBatch?: boolean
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
  readonly split?: readonly HistoryRoute[]
  readonly groups?: { size: number; cursor?: string; preferred?: readonly HistoryProvider[] }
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
  if (cursor === undefined || isGroupCursor(cursor)) {
    const size = route(providers, kind, query)?.providers[0]?.maxBatchChains
    const preferred = providers.filter(
      provider =>
        provider.preferBeforeBatch && chainIds.some(chain => provider.chainIds.includes(chain))
    )
    if (chainIds.length > 1 && preferred.length) {
      return { kind, query, providers, groups: { size: size ?? 1, cursor, preferred } }
    }
    if (size && chainIds.length > size) return { kind, query, providers, groups: { size, cursor } }
    if (cursor !== undefined) return null
  }
  return historyRoutes(providers, kind, query, cursor)
}

function historyRoutes(
  providers: readonly HistoryProvider[],
  kind: HistoryKind,
  query: HistoryQuery,
  cursor?: string
): HistoryRequest | null {
  const { chainIds } = query
  if (chainIds.length === 1 || (cursor !== undefined && !cursor.startsWith(SPLIT_CURSOR))) {
    return route(providers, kind, query, cursor)
  }
  let cursors: Record<string, unknown> | undefined
  if (cursor !== undefined) {
    try {
      const decoded: unknown = JSON.parse(cursor.slice(SPLIT_CURSOR.length))
      if (!isRecord(decoded) || Object.keys(decoded).length !== chainIds.length) return null
      cursors = decoded
    } catch {
      return null
    }
  }
  const explorers = providers.filter(provider => provider.singleChainOnly)
  const pageSize = Math.floor((query.pageSize ?? HISTORY_PAGE_SIZE[kind]) / chainIds.length)
  const split: HistoryRoute[] = []
  for (const chainId of chainIds) {
    const token = cursors?.[chainId]
    if (token === null) continue
    if (cursors && typeof token !== 'string') return null
    const single = route(
      explorers,
      kind,
      { ...query, chainIds: [chainId], pageSize },
      typeof token === 'string' ? token : undefined
    )
    if (!single) return null
    split.push(single)
  }
  if (split.length === 0) return null
  const batch = route(cursors ? [] : providers, kind, query)
  if (!batch) return null
  return split.some(single => single.providers.length) ? { ...batch, split } : batch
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

async function readRoute(request: HistoryRoute, signal: AbortSignal, remainingMs?: number) {
  const { providers, kind } = request
  if (!providers.length) throw new UpstreamError(503, 'No history provider configured')
  if (providers.length === 1 && remainingMs === undefined)
    return readProviderPage(providers[0], request, signal)

  const timeout = Math.min(kind === 'transfers' ? 23_000 : 15_000, remainingMs ?? Infinity)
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

async function readSplitPage(
  request: HistoryRequest,
  routes: readonly HistoryRoute[],
  signal: AbortSignal,
  deadline: number,
  batchError?: unknown
) {
  const pages = new Map<ChainId, Awaited<ReturnType<typeof readRoute>>>()
  let failure = batchError
  let position = 0
  async function readNext() {
    while (position < routes.length && !signal.aborted) {
      const single = routes[position++]
      if (!single.providers.length) continue
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      try {
        const page = await readRoute(single, signal, remaining)
        if (!page.failedChainIds?.length) pages.set(single.query.chainIds[0], page)
      } catch (error) {
        failure ??= error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(routes.length, SPLIT_CONCURRENCY) }, readNext))
  if (signal.aborted) throw new UpstreamError(499, 'Request cancelled')
  if (!pages.size) throw failure ?? new UpstreamError(504, 'History request timed out')
  const failedChainIds = routes
    .map(single => single.query.chainIds[0])
    .filter(chainId => !pages.has(chainId))
  const items = request.query.chainIds.flatMap<HistoryTransaction | HistoryTransfer>(
    chainId => pages.get(chainId)?.items ?? []
  )
  const cursors = Object.fromEntries(
    request.query.chainIds.map(chainId => [chainId, pages.get(chainId)?.nextCursor ?? null])
  )
  const nextCursor = Object.values(cursors).some(Boolean)
    ? SPLIT_CURSOR + JSON.stringify(cursors)
    : undefined
  if (nextCursor && nextCursor.length > MAX_CURSOR_LENGTH)
    throw new UpstreamError(502, 'Invalid history cursor')
  return {
    version: 1,
    items: items.sort((left, right) => right.timestamp - left.timestamp),
    ...(nextCursor && { nextCursor }),
    ...(failedChainIds.length && { failedChainIds })
  }
}

async function readBatch(request: HistoryRequest, signal: AbortSignal) {
  const { split } = request
  if (!split) return readRoute(request, signal)
  const deadline = Date.now() + MULTICHAIN_TIMEOUT_MS
  if (!request.providers.length) return readSplitPage(request, split, signal, deadline)
  try {
    const page = await readRoute(request, signal, BATCH_TIMEOUT_MS)
    if (page.failedChainIds?.length !== request.query.chainIds.length) return page
    throw new UpstreamError(502, 'Invalid batch history')
  } catch (error) {
    if (signal.aborted) throw error
    return readSplitPage(request, split, signal, deadline, error)
  }
}

export async function readHistoryPage(
  request: HistoryRequest,
  signal: AbortSignal,
  origin: string
) {
  const { groups, query, kind, providers } = request
  if (!groups) return readBatch(request, signal)
  const { preferred } = groups
  const fallback = preferred
    ? providers.filter(provider => !preferred.includes(provider))
    : providers
  let failure: unknown
  let completed = 0
  async function readPreferred(chainId: ChainId, pageSize: number, active: AbortSignal) {
    const single = route(preferred ?? [], kind, { ...query, chainIds: [chainId], pageSize })
    if (!single?.providers.length) return
    try {
      const page = await readRoute(single, active)
      completed++
      return page
    } catch (error) {
      failure ??= error
    }
  }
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
      const batch = historyRoutes(
        cursor ? providers : fallback,
        kind,
        { ...query, chainIds, pageSize },
        cursor
      )
      try {
        if (!batch) throw new UpstreamError(503, 'History provider unavailable')
        const page = await readBatch(batch, active)
        if (page.failedChainIds?.length === chainIds.length)
          throw new UpstreamError(502, 'Invalid batch history')
        completed++
        return page
      } catch (error) {
        if (active.aborted) throw error
        failure ??= error
        return { items: [], failedChainIds: chainIds }
      }
    },
    preferred ? readPreferred : undefined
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
