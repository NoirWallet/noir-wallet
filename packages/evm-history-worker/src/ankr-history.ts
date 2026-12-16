import { type AnkrClient, UpstreamError } from './ankr-client'
import {
  HISTORY_PAGE_SIZE,
  isEvmAddress,
  isRecord,
  type ChainId,
  type HistoryKind,
  type HistoryPage,
  type HistoryProvider,
  type HistoryQuery,
  type HistoryTransaction,
  type HistoryTransfer
} from './history'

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

const HISTORY_CHAIN_IDS = Object.keys(CHAIN_ID_TO_ANKR).map(id => `eip155:${id}` as ChainId)
export const MAX_PAGE_TOKEN_LENGTH = 512
const UINT256_LIMIT = 1n << 256n
const DISPLAY_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/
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

export function parseAnkrHistoryResult(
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

class InvalidHistoryItem extends Error {}

function address(value: unknown): string {
  if (!isEvmAddress(value)) throw new InvalidHistoryItem()
  return value.toLowerCase()
}

function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value))
    throw new InvalidHistoryItem()
  return value.toLowerCase()
}

function quantity(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)) {
    throw new InvalidHistoryItem()
  }
  return BigInt(value)
}

function safeNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new InvalidHistoryItem()
  }
  return value
}

function timestamp(seconds: unknown): number {
  return safeNumber(safeNumber(seconds) * 1_000)
}

function transaction(raw: AnkrItem, chainId: ChainId): HistoryTransaction {
  if (
    (raw.status !== '0x0' && raw.status !== '0x1') ||
    typeof raw.input !== 'string' ||
    !/^0x(?:[0-9a-fA-F]{2})*$/.test(raw.input)
  ) {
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
    input: raw.input.toLowerCase()
  }
}

function tokenMetadata(symbol: unknown, decimals: unknown) {
  if (typeof symbol !== 'string' || typeof decimals !== 'number') return
  const normalized = symbol.normalize('NFC')
  if (
    normalized.length > 0 &&
    normalized.length <= 64 &&
    normalized.trim() === normalized &&
    [...normalized].length <= 32 &&
    !DISPLAY_CONTROLS.test(normalized) &&
    Number.isSafeInteger(decimals) &&
    decimals >= 0 &&
    decimals <= 255
  ) {
    return { symbol: normalized, decimals }
  }
}

function transfer(raw: AnkrItem, chainId: ChainId): HistoryTransfer | null {
  if (typeof raw.tokenType === 'string' && raw.tokenType.toUpperCase() !== 'ERC20') return null
  const contractAddress = address(raw.contractAddress)
  const amountRaw = raw.valueRawInteger
  if (
    /^0x0{40}$/.test(contractAddress) ||
    typeof amountRaw !== 'string' ||
    !/^(0|[1-9][0-9]{0,77})$/.test(amountRaw) ||
    BigInt(amountRaw) >= UINT256_LIMIT
  ) {
    throw new InvalidHistoryItem()
  }
  const logIndex =
    typeof raw.logIndex === 'string' && /^\d+$/.test(raw.logIndex)
      ? Number(raw.logIndex)
      : raw.logIndex
  return {
    chainId,
    transactionHash: hash(raw.transactionHash),
    blockHeight: safeNumber(raw.blockHeight),
    from: address(raw.fromAddress),
    to: address(raw.toAddress),
    timestamp: timestamp(raw.timestamp),
    contractAddress,
    amountRaw,
    ...tokenMetadata(raw.tokenSymbol, raw.tokenDecimals),
    ...(typeof logIndex === 'number' &&
      Number.isSafeInteger(logIndex) &&
      logIndex >= 0 && { logIndex })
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
    const chainIds = new Map(query.chainIds.map(chainId => [blockchain(chainId), chainId]))
    const pageSize = HISTORY_PAGE_SIZE[kind]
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
    chainIds: HISTORY_CHAIN_IDS,
    isPageToken: isAnkrPageToken,
    transactions: (query, signal) => readPage('transactions', query, signal, transaction),
    transfers: (query, signal) => readPage('transfers', query, signal, transfer)
  }
}
