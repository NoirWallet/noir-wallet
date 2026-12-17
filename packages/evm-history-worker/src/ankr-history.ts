import type { AnkrClient } from './ankr-client'
import { UpstreamError } from './upstream'
import { isGroupCursor, readHistoryGroups } from './history-groups'
import {
  HISTORY_PAGE_SIZE,
  isRecord,
  type ChainId,
  type HistoryKind,
  type HistoryPage,
  type HistoryProvider,
  type HistoryQuery,
  type HistoryTransaction,
  type HistoryTransfer
} from './history'
import {
  InvalidHistoryItem,
  address,
  calldata,
  decimal,
  hash,
  safeNumber,
  timestamp,
  tokenMetadata,
  transferFields
} from './history-fields'

export const CHAIN_ID_TO_ANKR: Readonly<Record<string, string>> = Object.freeze({
  '1': 'eth',
  '56': 'bsc',
  '100': 'gnosis',
  '42161': 'arbitrum',
  '137': 'polygon',
  '196': 'xlayer',
  '10': 'optimism',
  '8453': 'base',
  '43114': 'avalanche',
  '11155111': 'eth_sepolia',
  '84532': 'base_sepolia',
  '11155420': 'optimism_sepolia',
  '80002': 'polygon_amoy',
  '43113': 'avalanche_fuji'
})

export const ANKR_HISTORY_CHAIN_IDS = Object.keys(CHAIN_ID_TO_ANKR).map(
  id => `eip155:${id}` as ChainId
)
export const MAX_PAGE_TOKEN_LENGTH = 512
const MAX_BATCH_CHAINS = 3
const METHODS = {
  transactions: 'ankr_getTransactionsByAddress',
  transfers: 'ankr_getTokenTransfers'
} as const

export function isAnkrPageToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PAGE_TOKEN_LENGTH &&
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

type AnkrItem = Record<string, unknown> & { blockchain: string }

function parseAnkrHistoryResult(
  result: unknown,
  kind: HistoryKind,
  expected: Pick<ReadonlySet<string>, 'has'>
) {
  if (!isRecord(result)) throw new UpstreamError(502, 'Ankr returned invalid history data')
  const items = result[kind]
  const nextPageToken = result.nextPageToken
  if (
    !Array.isArray(items) ||
    !items.every(
      (item): item is AnkrItem =>
        isRecord(item) && typeof item.blockchain === 'string' && expected.has(item.blockchain)
    ) ||
    (nextPageToken !== undefined &&
      (typeof nextPageToken !== 'string' || nextPageToken.length > MAX_PAGE_TOKEN_LENGTH))
  ) {
    throw new UpstreamError(502, 'Ankr returned invalid history data')
  }
  return { items, nextPageToken }
}

export async function readAnkrRpcHistory(
  client: AnkrClient,
  request: {
    method: (typeof METHODS)[HistoryKind]
    params: Record<string, unknown>
    blockchains: ReadonlySet<string>
  },
  signal: AbortSignal,
  origin: string
) {
  const { method, params, blockchains } = request
  const kind = method === METHODS.transactions ? 'transactions' : 'transfers'
  const { pageToken, descOrder, address, fromBlock } = params
  if (blockchains.size <= MAX_BATCH_CHAINS) {
    if (isGroupCursor(pageToken)) throw new UpstreamError(410, 'History cursor expired')
    const result = await client.request(method, params, signal)
    parseAnkrHistoryResult(result, kind, blockchains)
    return result
  }
  if (pageToken !== undefined && !isGroupCursor(pageToken)) {
    throw new UpstreamError(410, 'History cursor expired')
  }
  const { pages, nextCursor } = await readHistoryGroups(
    {
      origin,
      scope: [method, address, fromBlock, descOrder],
      chains: [...blockchains],
      groupSize: MAX_BATCH_CHAINS,
      pageSize: typeof params.pageSize === 'number' ? params.pageSize : HISTORY_PAGE_SIZE[kind],
      cursor: pageToken
    },
    signal,
    async (blockchain, pageSize, token, active) => {
      const result = await client.request(
        method,
        { ...params, blockchain, pageSize, pageToken: token },
        active
      )
      const page = parseAnkrHistoryResult(result, kind, new Set(blockchain))
      if (
        page.items.length > pageSize ||
        (page.nextPageToken && !isAnkrPageToken(page.nextPageToken))
      ) {
        throw new UpstreamError(502, 'Ankr returned invalid history data')
      }
      return { items: page.items, nextCursor: page.nextPageToken || undefined }
    }
  )
  const items = pages.flatMap(page => page.items)
  const direction = descOrder === false ? 1 : -1
  items.sort((left, right) => direction * (Number(left.timestamp) - Number(right.timestamp)))
  return { [kind]: items, ...(nextCursor && { nextPageToken: nextCursor }) }
}

function quantity(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)) {
    throw new InvalidHistoryItem()
  }
  return BigInt(value)
}

function transaction(raw: AnkrItem, chainId: ChainId): HistoryTransaction {
  if (raw.status !== '0x0' && raw.status !== '0x1') {
    throw new InvalidHistoryItem()
  }
  return {
    chainId,
    transactionHash: hash(raw.hash),
    blockHash: hash(raw.blockHash),
    blockHeight: safeNumber(Number(quantity(raw.blockNumber))),
    from: address(raw.from),
    ...(raw.to === null || raw.to === '' ? {} : { to: address(raw.to) }),
    valueRaw: quantity(raw.value).toString(),
    gasPriceRaw: quantity(raw.gasPrice).toString(),
    gasUsed: quantity(raw.gasUsed).toString(),
    nonce: quantity(raw.nonce).toString(),
    timestamp: timestamp(Number(quantity(raw.timestamp))),
    failed: raw.status === '0x0',
    input: calldata(raw.input)
  }
}

function transfer(raw: AnkrItem, chainId: ChainId): HistoryTransfer | null {
  if (typeof raw.tokenType === 'string' && raw.tokenType.toUpperCase() !== 'ERC20') return null
  return {
    chainId,
    transactionHash: hash(raw.transactionHash),
    blockHeight: safeNumber(raw.blockHeight),
    from: address(raw.fromAddress),
    to: address(raw.toAddress),
    timestamp: timestamp(raw.timestamp),
    amountRaw: decimal(raw.valueRawInteger),
    ...transferFields(raw.contractAddress, raw.logIndex),
    ...tokenMetadata(raw.tokenSymbol, raw.tokenDecimals)
  }
}

function blockchain(chainId: ChainId): string {
  return CHAIN_ID_TO_ANKR[chainId.slice('eip155:'.length)]
}

export function createAnkrHistoryProvider(client: AnkrClient): HistoryProvider {
  async function readPage<Item extends HistoryTransaction | HistoryTransfer>(
    kind: HistoryKind,
    query: HistoryQuery,
    signal: AbortSignal,
    normalize: (raw: AnkrItem, chainId: ChainId) => Item | null
  ): Promise<HistoryPage<Item>> {
    if (query.chainIds.length > MAX_BATCH_CHAINS)
      throw new UpstreamError(410, 'History cursor expired')
    const chainIds = new Map(query.chainIds.map(chainId => [blockchain(chainId), chainId]))
    const pageSize = query.pageSize ?? HISTORY_PAGE_SIZE[kind]
    const result = await client.request(
      METHODS[kind],
      {
        blockchain: [...chainIds.keys()],
        address: kind === 'transactions' ? query.address : [query.address],
        pageSize,
        descOrder: true,
        fromBlock: query.fromBlock,
        pageToken: query.pageToken
      },
      signal
    )
    const page = parseAnkrHistoryResult(result, kind, chainIds)
    if (page.items.length > pageSize) throw new UpstreamError(502, 'Ankr history page too large')
    const items: Item[] = []
    const failed = new Set<ChainId>()
    for (const raw of page.items) {
      const chainId = chainIds.get(raw.blockchain)!
      if (failed.has(chainId)) continue
      try {
        const item = normalize(raw, chainId)
        if (item) items.push(item)
      } catch (error) {
        if (!(error instanceof InvalidHistoryItem)) throw error
        failed.add(chainId)
      }
    }
    return {
      items: failed.size ? items.filter(item => !failed.has(item.chainId)) : items,
      failedChainIds: [...failed],
      nextPageToken: page.nextPageToken
    }
  }

  return {
    cursorPrefix: 'a:',
    maxBatchChains: MAX_BATCH_CHAINS,
    chainIds: ANKR_HISTORY_CHAIN_IDS,
    isPageToken: isAnkrPageToken,
    transactions: (query, signal) => readPage('transactions', query, signal, transaction),
    transfers: (query, signal) => readPage('transfers', query, signal, transfer)
  }
}
