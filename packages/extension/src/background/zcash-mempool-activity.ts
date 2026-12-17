import { WALLET_CONFIG, ZEC_DECIMALS } from '@/config/wallet'
import type { ActivityItem, ActivityScope } from '@/core/activity'
import { getZcashChainId } from '@/core/chains/registry/product-chain-definitions'
import { parseKeyringSessionDescriptor } from '@/core/keyring/ports'
import { CREDENTIAL_SESSION_DESCRIPTOR_KEY } from '@/core/wallet/credential-session-state'
import { bonsaiTransactionId } from '@/core/zcash/bonsai'
import { mapZcashV1TransactionToActivityItem } from '@/infrastructure/activity/zcash-v1-activity-source'
import { isBonsaiEnabled } from '@/infrastructure/chains/rpc-endpoints'
import { SerialTaskQueue } from '@/lib/async-utils'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { localTxHashSet, normalizeTxHash } from '@/lib/tx-history-dedup'
import type { Network, Transaction } from '@/types'
import { isRuntimeRecord } from '@/lib/runtime-message-security'

type ZcashMempoolReceive = NonNullable<ReturnType<typeof parseMempoolReceive>>

export function parseMempoolReceive(value: unknown) {
  if (!isRuntimeRecord(value)) return null
  const { network, walletId, accountId, txHash, amountZatoshis, observedAt, expiryHeight } = value
  const { bonsaiAddress, outputIndex } = value
  if (
    (network !== 'mainnet' && network !== 'testnet') ||
    typeof walletId !== 'string' ||
    !walletId.trim() ||
    typeof accountId !== 'string' ||
    !accountId.trim() ||
    typeof txHash !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(txHash.trim()) ||
    typeof amountZatoshis !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(amountZatoshis) ||
    BigInt(amountZatoshis) > 2_100_000_000_000_000n ||
    typeof observedAt !== 'number' ||
    !Number.isSafeInteger(observedAt) ||
    observedAt <= 0 ||
    (bonsaiAddress !== undefined &&
      (typeof bonsaiAddress !== 'string' || !/^[a-z0-9]{1,256}$/.test(bonsaiAddress))) ||
    (outputIndex !== undefined &&
      (!bonsaiAddress ||
        typeof outputIndex !== 'number' ||
        !Number.isInteger(outputIndex) ||
        outputIndex < 0 ||
        outputIndex > 0xffffffff)) ||
    (expiryHeight !== undefined &&
      (typeof expiryHeight !== 'number' ||
        !Number.isSafeInteger(expiryHeight) ||
        expiryHeight < 0 ||
        expiryHeight > 0xffffffff))
  )
    return null
  return {
    network,
    walletId,
    accountId,
    txHash: normalizeTxHash(txHash),
    amountZatoshis,
    observedAt,
    ...(bonsaiAddress ? { bonsaiAddress, outputIndex } : {}),
    ...(expiryHeight ? { expiryHeight } : {})
  } as const
}

const SESSION_KEY = 'zcash_mempool_receives'
const queue = new SerialTaskQueue()

function identity(row: ZcashMempoolReceive): string {
  return JSON.stringify([row.network, row.walletId, row.accountId, row.txHash, row.bonsaiAddress])
}

async function readSession() {
  const stored = await chrome.storage.session.get([SESSION_KEY, CREDENTIAL_SESSION_DESCRIPTOR_KEY])
  const saved = stored[SESSION_KEY]
  const rows = new Map<string, ZcashMempoolReceive>()
  let epoch: string | undefined
  try {
    const descriptor = parseKeyringSessionDescriptor(stored[CREDENTIAL_SESSION_DESCRIPTOR_KEY])
    if (Date.now() < (descriptor.expiresAt ?? Infinity)) epoch = descriptor.globalUnlockEpoch
  } catch {
    epoch = undefined
  }
  if (epoch && saved?.epoch === epoch && Array.isArray(saved.rows)) {
    for (const value of saved.rows) {
      const row = parseMempoolReceive(value)
      if (row) rows.set(identity(row), row)
    }
  }
  async function save() {
    if (!rows.size) return chrome.storage.session.remove(SESSION_KEY)
    await chrome.storage.session.set({ [SESSION_KEY]: { epoch, rows: [...rows.values()] } })
  }
  async function prune(keep: (row: ZcashMempoolReceive) => boolean) {
    const size = rows.size
    for (const [key, row] of rows) if (!keep(row)) rows.delete(key)
    if (saved === undefined || (size && rows.size === size)) return false
    await save()
    return true
  }
  return { epoch, rows, save, prune }
}

function notifyActivity() {
  void chrome.runtime.sendMessage({ type: 'TRANSACTION_UPDATED' }).catch(() => {})
}

export function addMempoolReceives(
  expectedEpoch: string,
  incoming: readonly ZcashMempoolReceive[],
  isActive: () => boolean
) {
  return queue.run(async () => {
    const { epoch, rows, save } = await readSession()
    if (!epoch || epoch !== expectedEpoch || !isActive()) return
    const added = []
    for (const row of incoming) {
      const key = identity(row)
      if (rows.has(key)) continue
      added.push(key)
      rows.set(key, row)
    }
    if (!added.length) return
    await save()
    if (isActive()) return notifyActivity()
    for (const key of added) rows.delete(key)
    await save()
  })
}

export function pruneMempoolReceives(keep: (row: ZcashMempoolReceive) => boolean) {
  return queue.run(async () => {
    const { prune } = await readSession()
    if (await prune(keep)) notifyActivity()
  })
}

function toTransaction(row: ZcashMempoolReceive): Transaction {
  return {
    id: row.bonsaiAddress ? bonsaiTransactionId(row.txHash, row.outputIndex) : `wasm_${row.txHash}`,
    network: row.network,
    txHash: row.txHash,
    status: 'pending',
    type: 'receive',
    fromType: row.bonsaiAddress ? 'bonsai' : 'shielded',
    from: '',
    to: row.bonsaiAddress ?? '',
    amount: formatBaseUnitDecimalAmount(row.amountZatoshis, ZEC_DECIMALS),
    fee: '0',
    timestamp: row.observedAt
  }
}

export function reconcileMempoolReceives(
  { network, walletId, accountId }: Pick<ZcashMempoolReceive, 'network' | 'walletId' | 'accountId'>,
  history: readonly Transaction[],
  options: {
    scan?: { height: number; isActive: () => boolean; bonsai?: boolean }
    records?: readonly Pick<ActivityItem, 'segments'>[]
  }
) {
  return queue.run(async () => {
    if (!WALLET_CONFIG.SYNC.MEMPOOL_RECEIVES) return []
    const { rows, prune } = await readSession()
    const { scan, records = [] } = options
    if (!rows.size || (scan && !scan.isActive())) return []
    const transactions = history.filter(transaction => transaction?.network === network)
    const known = localTxHashSet(transactions)
    const received = new Set<string>()
    for (const transaction of transactions) {
      const hash = normalizeTxHash(transaction.txHash)
      if (transaction.type === 'receive')
        received.add(`${hash}:${transaction.fromType === 'bonsai'}`)
      else known.add(hash)
    }
    const chainId = getZcashChainId(network)
    for (const item of records) {
      for (const segment of item.segments) {
        if (segment.target.kind === 'onchain' && segment.target.chainId === chainId) {
          known.add(normalizeTxHash(segment.evidence?.transactionHash))
        }
      }
    }
    const incoming: ZcashMempoolReceive[] = []
    const changed = await prune(row => {
      if (row.network !== network || row.walletId !== walletId || row.accountId !== accountId)
        return true
      const bonsai = !!row.bonsaiAddress
      if (
        known.has(row.txHash) ||
        received.has(`${row.txHash}:${bonsai}`) ||
        (scan && !!scan.bonsai === bonsai && row.expiryHeight && row.expiryHeight <= scan.height)
      )
        return false
      incoming.push(row)
      return true
    }).catch(() => {})
    if (changed && scan?.bonsai) notifyActivity()
    return incoming
  })
}

export async function loadMempoolActivity(
  network: Network,
  scope: ActivityScope,
  history: readonly Transaction[],
  records: readonly Pick<ActivityItem, 'segments'>[]
): Promise<ActivityItem[]> {
  const rows = await reconcileMempoolReceives(
    { network, walletId: scope.keyDomainId, accountId: scope.accountId },
    history,
    { records }
  )
  return rows
    .filter(row => !row.bonsaiAddress || isBonsaiEnabled(network))
    .map(row => ({
      ...mapZcashV1TransactionToActivityItem(toTransaction(row), scope),
      provisional: true
    }))
}
