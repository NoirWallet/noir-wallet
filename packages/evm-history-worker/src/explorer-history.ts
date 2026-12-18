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
  balanceMetadata,
  calldata,
  decimal,
  hash,
  safeNumber,
  timestamp,
  tokenMetadata,
  transferFields
} from './history-fields'
import { readBoundedBody } from './read-bounded-body'
import { retryAfterMs, UpstreamError, withDeadline } from './upstream'

interface Explorer {
  readonly name: string
  readonly cursorPrefix: HistoryProvider['cursorPrefix']
  readonly chainIds: readonly ChainId[]
  readonly pageSize: Readonly<Record<HistoryKind, number>>
  readonly keyPattern: RegExp
  readonly fetchPage: (
    params: URLSearchParams,
    network: string,
    key: string,
    signal: AbortSignal
  ) => Promise<Response>
}

const ACTIONS = { transactions: 'txlist', transfers: 'tokentx' }
const TIMEOUT_MS = { transactions: 8_000, transfers: 16_000 }
const MIN_REFRESH_CREDITS = 40
const QUOTA_COOLDOWN_MS = 5 * 60_000

function isPageToken(token: unknown): token is string {
  return (
    typeof token === 'string' &&
    /^(?:[2-9]|[1-9]\d{1,3}):(0|[1-9]\d{0,15})$/.test(token) &&
    Number.isSafeInteger(Number(token.split(':')[1]))
  )
}

function baseFields(raw: Record<string, unknown>, chainId: ChainId) {
  return {
    chainId,
    transactionHash: hash(raw.hash),
    blockHeight: safeNumber(Number(decimal(raw.blockNumber))),
    from: address(raw.from),
    timestamp: timestamp(Number(decimal(raw.timeStamp)))
  }
}

type BaseFields = ReturnType<typeof baseFields>

function transaction(raw: Record<string, unknown>, fields: BaseFields): HistoryTransaction {
  if (
    (raw.isError !== '0' && raw.isError !== '1') ||
    (raw.txreceipt_status !== '0' && raw.txreceipt_status !== '1')
  )
    throw new InvalidHistoryItem()
  return {
    ...fields,
    ...(raw.to === null || raw.to === '' ? {} : { to: address(raw.to) }),
    blockHash: hash(raw.blockHash),
    valueRaw: decimal(raw.value),
    gasPriceRaw: decimal(raw.gasPrice),
    gasUsed: decimal(raw.gasUsed),
    nonce: decimal(raw.nonce),
    failed: raw.isError === '1' || raw.txreceipt_status === '0',
    input: calldata(raw.input)
  }
}

function tokenDecimals(value: unknown) {
  return typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : value
}

function detectedToken(row: unknown, network: string) {
  if (
    !isRecord(row) ||
    typeof row.type !== 'string' ||
    (row.chainId !== undefined && String(row.chainId) !== network)
  ) {
    throw new UpstreamError(502, 'Invalid token list')
  }
  if (!/^ERC-?20$/i.test(row.type) || row.balance === '0') return []
  const { contractAddress } = transferFields(row.contractAddress, undefined)
  const balanceRawInteger = decimal(row.balance)
  const metadata = balanceMetadata(row.name, row.symbol, tokenDecimals(row.decimals))
  if (!metadata) return []
  return [
    {
      chainId: `eip155:${network}`,
      contractAddress,
      balanceRawInteger,
      metadata
    }
  ]
}

function transfer(raw: Record<string, unknown>, fields: BaseFields): HistoryTransfer | null {
  if (
    raw.tokenID != null ||
    raw.tokenId != null ||
    (typeof raw.tokenType === 'string' && !/^ERC-?20$/i.test(raw.tokenType))
  )
    return null
  return {
    ...fields,
    to: address(raw.to),
    amountRaw: decimal(raw.value),
    ...transferFields(raw.contractAddress, raw.logIndex),
    ...tokenMetadata(raw.tokenSymbol, tokenDecimals(raw.tokenDecimal))
  }
}

async function readRows(
  response: Response,
  limit: number,
  name: string,
  action: string | null
): Promise<unknown[]> {
  const bytes = await readBoundedBody(
    response,
    8 * 1024 * 1024,
    () => new UpstreamError(502, `${name} response too large`)
  )
  const data: unknown = JSON.parse(new TextDecoder().decode(bytes))
  if (isRecord(data) && Array.isArray(data.result) && data.result.length <= limit) {
    if (data.status === '1' && data.message === 'OK') return data.result
    if (
      data.status === '0' &&
      data.result.length === 0 &&
      (action === 'tokenlist'
        ? data.message === 'No tokens found'
        : data.message === 'No transactions found' || data.message === 'No token transfers found')
    )
      return []
  }
  if (isRecord(data) && data.status === '0' && typeof data.result === 'string') {
    if (/daily limit|daily quota|invalid api key|missing api key/i.test(data.result)) {
      throw new UpstreamError(429, `${name} unavailable`, QUOTA_COOLDOWN_MS / 1000)
    }
    if (/rate limit|too many requests/i.test(data.result)) {
      throw new UpstreamError(429, `${name} rate limited`, 1)
    }
  }
  throw new UpstreamError(502, `Invalid ${name} history response`)
}

function createProvider(explorer: Explorer, key: string) {
  const { name } = explorer
  let cooldownUntil = 0

  async function request(
    params: URLSearchParams,
    network: string,
    limit: number,
    signal: AbortSignal
  ) {
    if (cooldownUntil > Date.now()) {
      throw new UpstreamError(
        429,
        `${name} unavailable`,
        Math.ceil((cooldownUntil - Date.now()) / 1_000)
      )
    }
    const response = await explorer.fetchPage(params, network, key, signal)
    const credits = response.headers.get('x-credits-remaining')
    if (
      [401, 402, 403].includes(response.status) ||
      (credits !== null && /^\d+$/.test(credits) && Number(credits) < MIN_REFRESH_CREDITS)
    ) {
      cooldownUntil = Math.max(cooldownUntil, Date.now() + QUOTA_COOLDOWN_MS)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 429) {
        const delay = retryAfterMs(response.headers.get('retry-after'))
        cooldownUntil = Math.max(cooldownUntil, Date.now() + delay)
        throw new UpstreamError(429, `${name} rate limited`, Math.ceil(delay / 1_000))
      }
      throw new UpstreamError(502, `${name} request failed`)
    }
    try {
      return await readRows(response, limit, name, params.get('action'))
    } catch (error) {
      if (error instanceof UpstreamError && error.retryAfterSeconds) {
        cooldownUntil = Math.max(cooldownUntil, Date.now() + error.retryAfterSeconds * 1_000)
      }
      throw error
    }
  }

  async function readPage<Item extends HistoryTransaction | HistoryTransfer>(
    kind: HistoryKind,
    query: HistoryQuery,
    signal: AbortSignal,
    normalize: (raw: Record<string, unknown>, fields: BaseFields) => Item | null
  ): Promise<HistoryPage<Item>> {
    const chainId = query.chainIds[0]
    const network = chainId.slice('eip155:'.length)
    const [page, endBlock] = query.pageToken?.split(':') ?? ['1']
    const limit = Math.min(explorer.pageSize[kind], query.pageSize ?? HISTORY_PAGE_SIZE[kind])
    const params = new URLSearchParams({
      module: 'account',
      action: ACTIONS[kind],
      address: query.address,
      startblock: String(query.fromBlock ?? 0),
      ...(endBlock && { endblock: endBlock }),
      page,
      offset: String(limit),
      sort: 'desc'
    })
    const rows = await withDeadline(signal, TIMEOUT_MS[kind], active =>
      request(params, network, limit, active)
    )
    const items: Item[] = []
    let head = endBlock === undefined ? undefined : Number(endBlock)
    for (const row of rows) {
      if (!isRecord(row) || (row.chainId !== undefined && String(row.chainId) !== network)) {
        throw new InvalidHistoryItem()
      }
      const fields = baseFields(row, chainId)
      head ??= fields.blockHeight
      if (fields.blockHeight > head || fields.blockHeight < (query.fromBlock ?? 0)) {
        throw new InvalidHistoryItem()
      }
      const item = normalize(row, fields)
      if (!item) continue
      if (item.from !== query.address && item.to !== query.address) throw new InvalidHistoryItem()
      items.push(item)
    }
    return {
      items,
      ...(rows.length === limit && { nextPageToken: `${Number(page) + 1}:${head}` })
    }
  }

  const provider: HistoryProvider = {
    cursorPrefix: explorer.cursorPrefix,
    chainIds: explorer.chainIds,
    singleChainOnly: true,
    isPageToken,
    transactions: (query, signal) => readPage('transactions', query, signal, transaction),
    transfers: (query, signal) => readPage('transfers', query, signal, transfer)
  }
  return {
    ...provider,
    async tokenList(network: string, owner: string, signal: AbortSignal) {
      const params = new URLSearchParams({ module: 'account', action: 'tokenlist', address: owner })
      const rows = await request(params, network, 10_000, signal)
      return rows.flatMap(row => detectedToken(row, network))
    }
  }
}

function explorerProvider(explorer: Explorer) {
  let current: { key: string; provider: ReturnType<typeof createProvider> } | undefined
  return (secret: unknown) => {
    const key = typeof secret === 'string' ? secret.trim() : ''
    if (!explorer.keyPattern.test(key)) return undefined
    if (current?.key !== key) current = { key, provider: createProvider(explorer, key) }
    return current.provider
  }
}

export const getBlockscoutHistoryProvider = explorerProvider({
  name: 'Blockscout',
  cursorPrefix: 'b:',
  chainIds: [
    'eip155:1',
    'eip155:10',
    'eip155:100',
    'eip155:42161',
    'eip155:11155111',
    'eip155:11155420'
  ],
  pageSize: HISTORY_PAGE_SIZE,
  keyPattern: /^proapi_[A-Za-z0-9_-]{1,512}$/,
  fetchPage(params, network, key, signal) {
    params.set('chain_id', network)
    return fetch(`https://api.blockscout.com/v2/api?${params}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      redirect: 'manual',
      signal
    })
  }
})

const etherscanProvider = explorerProvider({
  name: 'Etherscan',
  cursorPrefix: 'e:',
  chainIds: ['eip155:137', 'eip155:1', 'eip155:42161'],
  pageSize: { transactions: HISTORY_PAGE_SIZE.transactions, transfers: 1_000 },
  keyPattern: /^[A-Za-z0-9]{34}$/,
  fetchPage(params, network, key, signal) {
    params.set('chainid', network)
    params.set('apikey', key)
    return fetch(`https://api.etherscan.io/v2/api?${params}`, { redirect: 'manual', signal })
  }
})

export function getEtherscanHistoryProvider(
  secret: unknown,
  paid = false
): HistoryProvider | undefined {
  const provider = etherscanProvider(secret)
  if (!provider || !paid) return provider
  return { ...provider, chainIds: [...provider.chainIds, 'eip155:56', 'eip155:8453'] }
}
