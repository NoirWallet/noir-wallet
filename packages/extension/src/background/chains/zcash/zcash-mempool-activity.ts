import { WALLET_CONFIG, ZEC_DECIMALS } from '@/config/wallet'
import type { ActivityItem, ActivityScope } from '@/core/activity'
import { getZcashChainId } from '@/core/chains/registry/product-chain-definitions'
import { parseKeyringSessionDescriptor } from '@/core/keyring/ports'
import { CREDENTIAL_SESSION_DESCRIPTOR_KEY } from '@/core/wallet/credential-session-state'
import {
  bonsaiTransactionId,
  findBonsaiReceiverIndex,
  type BonsaiAccountProjection
} from '@/core/zcash/bonsai'
import { mapZcashV1TransactionToActivityItem } from '@/infrastructure/activity/zcash-v1-activity-source'
import { isBonsaiEnabled } from '@/infrastructure/chains/rpc-endpoints'
import { SerialTaskQueue } from '@/lib/async-utils'
import { safeBig } from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { localTxHashSet, normalizeTxHash } from '@/lib/tx-history-dedup'
import type { AccountData, Network, Transaction } from '@/types'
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
    ...(expiryHeight ? { expiryHeight } : {}),
    ...(expiryHeight && value.expired === true ? { expired: true } : {})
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
  return { epoch, rows, save, stale: saved !== undefined && !rows.size }
}

export async function hasRecentMempoolReceive(
  network: Network,
  walletId: string,
  accountIds: ReadonlySet<string>,
  now: number
): Promise<boolean> {
  if (!WALLET_CONFIG.SYNC.MEMPOOL_RECEIVES) return false
  const { rows } = await readSession()
  for (const row of rows.values()) {
    if (
      row.network === network &&
      row.walletId === walletId &&
      accountIds.has(row.accountId) &&
      !row.expired &&
      (!row.bonsaiAddress || isBonsaiEnabled(network)) &&
      row.observedAt <= now &&
      now - row.observedAt < WALLET_CONFIG.SYNC.UNMINED_RECEIVE_SYNC_MS
    )
      return true
  }
  return false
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
    const { rows, save, stale } = await readSession()
    const size = rows.size
    for (const [key, row] of rows) if (!keep(row)) rows.delete(key)
    if (!stale && rows.size === size) return
    await save()
    notifyActivity()
  })
}

type ProvisionalReceipt = Pick<
  Transaction,
  'id' | 'txHash' | 'fromType' | 'to' | 'amount' | 'timestamp'
> &
  (
    | { status: 'pending' }
    | { status: 'confirming'; confirmations: number; requiredConfirmations?: number }
    | { status: 'failed'; failureReason: 'expired' }
  )

function receiptKey(hash: string, pool: Transaction['fromType'], to = '') {
  return `${normalizeTxHash(hash)}:${pool}:${pool === 'bonsai' ? to : ''}`
}

export interface LocalReceiptContext {
  account: AccountData
  bonsai?: BonsaiAccountProjection
  siblingSends: readonly Transaction[]
}

function localReceipts(
  network: Network,
  history: readonly Transaction[],
  local?: LocalReceiptContext
) {
  const receipts = new Map<string, ProvisionalReceipt>()
  if (!local) return receipts
  const { account, bonsai, siblingSends } = local
  const addresses = account.networkAddresses?.[network]
  if (!addresses) return receipts
  const sends = siblingSends.length ? history.concat(siblingSends) : history
  for (const tx of sends) {
    if (
      tx?.network !== network ||
      (tx.type !== 'send' && tx.type !== 'shield' && tx.type !== 'unshield') ||
      (tx.status !== 'pending' && tx.status !== 'confirming') ||
      tx.id.startsWith('wasm_') ||
      !tx.to ||
      tx.submissionUnknown ||
      tx.replacedByTxHash ||
      tx.settledSelfTransferAmount ||
      tx.quoteBinding ||
      tx.depositAddress ||
      !/^[a-f0-9]{64}$/i.test(tx.txHash)
    )
      continue
    const shielded =
      tx.to === addresses.shielded ||
      tx.to === addresses.fullUnified ||
      account.networkShieldedReceiveAddressHistory?.[network]?.some(
        address => tx.to === address.shielded || tx.to === address.fullUnified
      )
    const pool = shielded
      ? 'shielded'
      : tx.to === addresses.transparent
        ? 'transparent'
        : tx.to === addresses.bonsai || findBonsaiReceiverIndex(bonsai, tx.to) !== undefined
          ? 'bonsai'
          : undefined
    if (!pool) continue
    const fee = tx.type === 'shield' ? safeBig(tx.fee) : undefined
    if (fee && (!fee.gt(0) || pool !== 'shielded')) continue
    const amount = safeBig(tx.amount).minus(fee ?? 0)
    if (!amount.gt(0) || !amount.eq(amount.round(ZEC_DECIMALS))) continue
    const hash = normalizeTxHash(tx.txHash)
    const { confirmations = 0, requiredConfirmations } = tx
    const confirming =
      tx.status === 'confirming' &&
      Number.isSafeInteger(confirmations) &&
      confirmations > 0 &&
      (requiredConfirmations === undefined ||
        (Number.isSafeInteger(requiredConfirmations) && requiredConfirmations > 0))
    receipts.set(receiptKey(hash, pool, tx.to), {
      id: pool === 'bonsai' ? bonsaiTransactionId(hash) : `receive:${tx.id}`,
      txHash: hash,
      fromType: pool,
      to: tx.to,
      amount: amount.toFixed(),
      timestamp: tx.timestamp,
      ...(confirming
        ? { status: 'confirming', confirmations, requiredConfirmations }
        : { status: 'pending' })
    })
  }
  return receipts
}

export function reconcileMempoolReceives(
  { network, walletId, accountId }: Pick<ZcashMempoolReceive, 'network' | 'walletId' | 'accountId'>,
  history: readonly Transaction[],
  options: {
    scan?: { height: number; isActive: () => boolean; bonsai?: boolean }
    records?: readonly Pick<ActivityItem, 'segments'>[]
    local?: LocalReceiptContext
  }
) {
  return queue.run(async () => {
    if (!WALLET_CONFIG.SYNC.MEMPOOL_RECEIVES) return []
    const { epoch, rows, save } = await readSession()
    const { scan, records = [] } = options
    if (!epoch || (scan && (!rows.size || !scan.isActive()))) return []
    const local = options.local?.account.id === accountId ? options.local : undefined
    const incoming = localReceipts(network, history, local)
    if (!rows.size && !incoming.size) return []
    const transactions = history.filter(transaction => transaction?.network === network)
    const known = rows.size ? localTxHashSet(transactions) : undefined
    const received = new Set<string>()
    for (const tx of transactions) {
      if (tx.type === 'receive') {
        const key = receiptKey(tx.txHash, tx.fromType, tx.to)
        incoming.delete(key)
        if (known) received.add(key)
      } else if (tx.id.startsWith('wasm_')) {
        known?.add(normalizeTxHash(tx.txHash))
      }
    }
    if (!known) return [...incoming.values()]
    const chainId = getZcashChainId(network)
    for (const item of records) {
      for (const segment of item.segments) {
        if (segment.target.kind === 'onchain' && segment.target.chainId === chainId) {
          known.add(normalizeTxHash(segment.evidence?.transactionHash))
        }
      }
    }
    const size = rows.size
    let cancelled = false
    for (const [id, row] of rows) {
      if (row.network !== network || row.walletId !== walletId || row.accountId !== accountId)
        continue
      const pool = row.bonsaiAddress ? 'bonsai' : 'shielded'
      const key = receiptKey(row.txHash, pool, row.bonsaiAddress)
      if (known.has(row.txHash) || received.has(key)) {
        rows.delete(id)
      } else if (!scan) {
        if (incoming.get(key)?.status === 'confirming') continue
        incoming.set(key, {
          id: row.bonsaiAddress
            ? bonsaiTransactionId(row.txHash, row.outputIndex)
            : `wasm_${row.txHash}`,
          txHash: row.txHash,
          ...(row.expired ? { status: 'failed', failureReason: 'expired' } : { status: 'pending' }),
          fromType: pool,
          to: row.bonsaiAddress ?? '',
          amount: formatBaseUnitDecimalAmount(row.amountZatoshis, ZEC_DECIMALS),
          timestamp: row.observedAt
        })
      } else if (
        !row.expired &&
        !!scan.bonsai === !!row.bonsaiAddress &&
        row.expiryHeight &&
        row.expiryHeight <= scan.height
      ) {
        rows.set(id, { ...row, expired: true })
        cancelled = true
      }
    }
    if (cancelled || rows.size !== size)
      await save()
        .then(cancelled ? notifyActivity : undefined)
        .catch(() => {})
    return [...incoming.values()]
  })
}

export async function loadMempoolActivity(
  network: Network,
  scope: ActivityScope,
  history: readonly Transaction[],
  records: readonly Pick<ActivityItem, 'segments'>[],
  local?: LocalReceiptContext
): Promise<ActivityItem[]> {
  const rows = await reconcileMempoolReceives(
    { network, walletId: scope.keyDomainId, accountId: scope.accountId },
    history,
    { records, local }
  )
  return rows
    .filter(row => row.fromType !== 'bonsai' || isBonsaiEnabled(network))
    .map(row => ({
      ...mapZcashV1TransactionToActivityItem(
        { ...row, network, type: 'receive', from: '', fee: '0' },
        scope,
        undefined,
        true
      ),
      provisional: true
    }))
}
