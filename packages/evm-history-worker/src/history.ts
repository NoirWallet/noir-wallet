import { withDeadline } from './upstream'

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
  readonly isPageToken: (token: unknown) => token is string
  readonly transactions: (
    query: HistoryQuery,
    signal: AbortSignal
  ) => Promise<HistoryPage<HistoryTransaction>>
  readonly transfers: (
    query: HistoryQuery,
    signal: AbortSignal
  ) => Promise<HistoryPage<HistoryTransfer>>
}

interface HistoryRequest {
  readonly provider: HistoryProvider
  readonly fallback?: HistoryProvider
  readonly kind: HistoryKind
  readonly query: HistoryQuery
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

export function parseHistoryRequest(
  value: unknown,
  providers: readonly HistoryProvider[]
): HistoryRequest | null {
  if (!isRecord(value) || Object.keys(value).some(key => !REQUEST_FIELDS.has(key))) return null
  const { kind, chainIds, address, fromBlock, cursor } = value
  if (
    (kind !== 'transactions' && kind !== 'transfers') ||
    !Array.isArray(chainIds) ||
    chainIds.length === 0 ||
    chainIds.length > MAX_REQUEST_CHAINS ||
    !chainIds.every(isChainId) ||
    new Set(chainIds).size !== chainIds.length ||
    !isEvmAddress(address) ||
    (fromBlock !== undefined &&
      (typeof fromBlock !== 'number' || !Number.isSafeInteger(fromBlock) || fromBlock < 0)) ||
    (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH))
  ) {
    return null
  }
  const [provider, fallback] = providers.filter(
    candidate =>
      (cursor === undefined || cursor.startsWith(candidate.cursorPrefix)) &&
      (!candidate.singleChainOnly || chainIds.length === 1) &&
      chainIds.every(chainId => candidate.chainIds.includes(chainId))
  )
  if (!provider) return null
  const pageToken = cursor?.slice(provider.cursorPrefix.length)
  if (pageToken !== undefined && !provider.isPageToken(pageToken)) return null
  return {
    provider,
    fallback: cursor === undefined ? fallback : undefined,
    kind,
    query: { chainIds, address: address.toLowerCase(), fromBlock, pageToken }
  }
}

async function readProviderPage({ provider, kind, query }: HistoryRequest, signal: AbortSignal) {
  const { items, nextPageToken, failedChainIds } = await provider[kind](query, signal)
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

export async function readHistoryPage(request: HistoryRequest, signal: AbortSignal) {
  const { fallback, kind, query } = request
  if (!fallback) return readProviderPage(request, signal)

  return withDeadline(signal, kind === 'transfers' ? 23_000 : 15_000, async active => {
    try {
      return await readProviderPage(request, active)
    } catch (error) {
      if (active.aborted) throw error
      return readProviderPage({ provider: fallback, kind, query }, active)
    }
  })
}
