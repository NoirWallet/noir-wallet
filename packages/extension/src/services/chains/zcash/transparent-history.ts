import { ZCASH_CONFIRMATIONS } from '@/config/wallet'
import {
  getAddressTxids,
  getVerboseTransaction,
  lookupTransaction,
  type ZcashConfirmationRpc
} from '@/infrastructure/chains/zcash/zcash-node-rpc'
import { mapWithConcurrency } from '@/lib/async-utils'
import { loadTransparentTxCache, saveTransparentTxCache } from '@/lib/indexed-db'
import type { AccountData, Network, Transaction, TransactionDetail } from '@/types/wallet'
import {
  partitionVerboseTransactions,
  type VerboseTransaction
} from '@/core/wallet/transparent-history-cache'
import { MAX_ZCASH_ACTIVITY_DISCOVERIES } from '@/core/activity/activity-types'
import { isMinedZcashHeight } from '@/lib/transaction-status'
import { normalizeTxHash } from '@/lib/tx-history-dedup'
import {
  externalReceivesAwaitingConfirmation,
  getTransparentSendRecipient,
  mapVerboseTransactionToReceive,
  receiptProgress,
  type ReceiveObservation
} from '@/core/wallet/transparent-history'

const MAX_RECENT_TXS = 100
const FETCH_CONCURRENCY = 5
const HISTORY_CACHE_TTL_MS = 30_000
const DETAIL_RETRY_DELAY_MS = 800

export async function readExternalReceiveConfirmations(
  transactions: TransactionDetail[],
  rpc: ZcashConfirmationRpc,
  scannedHeight: number,
  signal?: AbortSignal
) {
  const pending = externalReceivesAwaitingConfirmation(transactions)
  const receipts = new Map<string, TransactionDetail>()
  for (const [tx, hash] of pending) {
    if (!receipts.has(hash) || tx.type === 'receive') receipts.set(hash, tx)
  }
  const observed = new Map<string, ReceiveObservation>()
  let requiredScanHeight = 0
  await mapWithConcurrency(
    [...receipts].slice(0, MAX_RECENT_TXS),
    FETCH_CONCURRENCY,
    async ([hash, tx]) => {
      if (signal?.aborted) return
      const lookup = await lookupTransaction(rpc, hash, signal, 'history')
      if (lookup.status !== 'confirmed') return
      const observation: ReceiveObservation = { confirmations: lookup.confirmations }
      const height = lookup.blockHeight ?? tx.blockHeight
      if (tx.type === 'receive' && isMinedZcashHeight(height)) {
        if (lookup.confirmations < (tx.confirmations ?? 0)) return
        observation.blockHeight = height
        const target = height + ZCASH_CONFIRMATIONS - 1
        if (lookup.confirmations >= ZCASH_CONFIRMATIONS && scannedHeight < target) {
          requiredScanHeight = Math.max(requiredScanHeight, target)
          observation.deferSettlement = true
        }
      }
      observed.set(hash, observation)
    }
  )
  return { observed, requiredScanHeight }
}

export type TransparentHistoryProgress =
  | { readonly kind: 'discovered'; readonly txids: readonly string[] }
  | { readonly kind: 'resolved'; readonly txid: string; readonly receipt: Transaction | null }

type ProgressListener = (progress: TransparentHistoryProgress) => void | Promise<void>
type HistoryRequest = {
  readonly promise: Promise<Transaction[]>
  readonly progress: TransparentHistoryProgress[]
  readonly listeners: Set<ProgressListener>
}

const transparentHistoryInFlight = new Map<string, HistoryRequest>()
const transparentHistoryCache = new Map<
  string,
  { timestamp: number; transactions: Transaction[] }
>()

async function readVerboseTransaction(baseUrl: string, txid: string, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
    const transaction = await getVerboseTransaction(baseUrl, txid, signal, 'history')
    if (normalizeTxHash(transaction?.txid) === normalizeTxHash(txid)) return transaction
  } catch {
    return undefined
  }
}

async function fetchTransparentReceiveTransactionsUncached(
  account: AccountData,
  network: Network,
  baseUrl: string,
  cacheKey?: string,
  confirmationHints: ReadonlyMap<string, number> = new Map(),
  onProgress?: ProgressListener
): Promise<{ transactions: Transaction[]; complete: boolean }> {
  const address = account.addresses.transparent
  if (!address) return { transactions: [], complete: true }

  // The wallet's own address cannot have activity before the wallet birthday,
  // so bound the node-side index scan with it.
  const txids = await getAddressTxids(baseUrl, address, account.birthdayHeight)
  if (txids.length === 0) return { transactions: [], complete: true }

  // Any input spending this address's UTXO references a funding tx that is
  // itself part of the address history, so this set is enough to decide
  // which prevouts must be resolved.
  const historyTxids = new Set(txids)
  const candidateTxids = [...new Set(txids.slice(-MAX_RECENT_TXS))].reverse()
  const progressTxids = new Set(candidateTxids.slice(0, MAX_ZCASH_ACTIVITY_DISCOVERIES))
  await onProgress?.({ kind: 'discovered', txids: [...progressTxids] })

  const persistedCache = cacheKey ? await loadTransparentTxCache(cacheKey) : {}
  const { reusable: txByTxid } = partitionVerboseTransactions(
    candidateTxids,
    persistedCache,
    ZCASH_CONFIRMATIONS
  )
  const requests = new Map<string, Promise<VerboseTransaction | undefined>>()
  const receipts = new Map<string, Transaction>()
  let complete = true

  const loadDetails = async (txid: string): Promise<VerboseTransaction | undefined> => {
    const available = txByTxid.get(txid)
    if (available) return available
    const pending = requests.get(txid)
    if (pending) return pending
    const request = readVerboseTransaction(baseUrl, txid)
      .then(transaction => {
        if (transaction) txByTxid.set(txid, transaction)
        return transaction
      })
      .finally(() => requests.delete(txid))
    requests.set(txid, request)
    return request
  }

  const resolveReceipt = async (txid: string) => {
    const transaction = await loadDetails(txid)
    if (!transaction) return undefined
    const prevouts = new Map<string, VerboseTransaction>()
    for (const input of transaction.vin ?? []) {
      if (!input.txid || !historyTxids.has(input.txid) || prevouts.has(input.txid)) continue
      const prevout =
        txByTxid.get(input.txid) ?? persistedCache[input.txid] ?? (await loadDetails(input.txid))
      if (!prevout) return undefined
      prevouts.set(input.txid, prevout)
    }
    return mapVerboseTransactionToReceive(
      transaction,
      prevouts,
      account,
      network,
      confirmationHints.get(normalizeTxHash(txid))
    )
  }

  await mapWithConcurrency(candidateTxids, FETCH_CONCURRENCY, async txid => {
    let receipt = await resolveReceipt(txid)
    if (receipt === undefined && progressTxids.has(txid)) {
      await new Promise<void>(resolve => setTimeout(resolve, DETAIL_RETRY_DELAY_MS))
      receipt = await resolveReceipt(txid)
    }
    if (receipt) receipts.set(txid, receipt)
    if (receipt === undefined) complete = false
    if (progressTxids.has(txid)) {
      await onProgress?.({ kind: 'resolved', txid, receipt: receipt ?? null })
    }
  })

  if (cacheKey) {
    await saveTransparentTxCache(cacheKey, txByTxid).catch(error => {
      console.warn('[TransparentHistory] Failed to persist transaction cache:', error)
    })
  }
  return {
    transactions: candidateTxids.reverse().flatMap(txid => {
      const receipt = receipts.get(txid)
      return receipt ? [receipt] : []
    }),
    complete
  }
}

function applyConfirmationHints(
  transactions: readonly Transaction[],
  confirmationHints: ReadonlyMap<string, number>
): Transaction[] {
  return transactions.map(transaction => {
    const hint = confirmationHints.get(normalizeTxHash(transaction.txHash)) ?? 0
    if (hint <= (transaction.confirmations ?? 0)) return transaction
    return { ...transaction, ...receiptProgress(hint) }
  })
}

export async function fetchTransparentReceiveTransactions(
  account: AccountData,
  network: Network,
  options?: {
    baseUrl?: string
    cacheKey?: string
    confirmationHints?: ReadonlyMap<string, number>
    onProgress?: ProgressListener
  }
): Promise<Transaction[]> {
  const address = account.addresses.transparent
  const baseUrl = options?.baseUrl
  if (!address || !baseUrl) return []

  const requestCacheKey = JSON.stringify([
    network,
    options?.cacheKey ?? account.id,
    address,
    account.birthdayHeight,
    baseUrl.replace(/\/+$/, '')
  ])
  const cached = transparentHistoryCache.get(requestCacheKey)
  const confirmationHints = options?.confirmationHints ?? new Map<string, number>()

  if (cached && Date.now() - cached.timestamp < HISTORY_CACHE_TTL_MS) {
    return applyConfirmationHints(cached.transactions, confirmationHints)
  }

  const pending = transparentHistoryInFlight.get(requestCacheKey)
  if (pending) {
    return observeTransparentHistory(pending, options?.onProgress).then(transactions =>
      applyConfirmationHints(transactions, confirmationHints)
    )
  }

  const progress: TransparentHistoryProgress[] = []
  const listeners = new Set<ProgressListener>()
  const request = fetchTransparentReceiveTransactionsUncached(
    account,
    network,
    baseUrl,
    options?.cacheKey,
    confirmationHints,
    async event => {
      progress.push(event)
      await Promise.allSettled([...listeners].map(listener => listener(event)))
    }
  )
    .then(({ transactions, complete }) => {
      if (complete) {
        transparentHistoryCache.set(requestCacheKey, { timestamp: Date.now(), transactions })
      }
      return transactions
    })
    .finally(() => {
      transparentHistoryInFlight.delete(requestCacheKey)
    })

  const current = { promise: request, progress, listeners }
  transparentHistoryInFlight.set(requestCacheKey, current)
  return observeTransparentHistory(current, options?.onProgress)
}

function observeTransparentHistory(request: HistoryRequest, listener?: ProgressListener) {
  if (!listener) return request.promise
  let tail = Promise.resolve()
  const enqueue: ProgressListener = event => {
    tail = tail.then(() => listener(event)).catch(() => {})
    return tail
  }
  for (const event of request.progress) void enqueue(event)
  request.listeners.add(enqueue)
  return request.promise.finally(async () => {
    request.listeners.delete(enqueue)
    await tail
  })
}

/** Only a single external destination accounting for the sent amount is unambiguous. */
export async function fetchMissingTransparentSendRecipients(
  transactions: readonly Transaction[],
  ownedAddresses: ReadonlySet<string>,
  options: { baseUrl: string; cacheKey: string; signal?: AbortSignal }
): Promise<Map<string, string>> {
  const candidates = transactions.filter(
    transaction =>
      transaction.type === 'send' &&
      !transaction.to &&
      /^[0-9a-f]{64}$/.test(normalizeTxHash(transaction.txHash))
  )
  const recipients = new Map<string, string>()
  if (!options.baseUrl || candidates.length === 0) return recipients

  options.signal?.throwIfAborted()
  const txids = [...new Set(candidates.map(transaction => normalizeTxHash(transaction.txHash)))]
  const cached = await loadTransparentTxCache(options.cacheKey)
  options.signal?.throwIfAborted()
  const { reusable, txidsToFetch } = partitionVerboseTransactions(txids, cached)
  await mapWithConcurrency(txidsToFetch, FETCH_CONCURRENCY, async txid => {
    const transaction = await readVerboseTransaction(options.baseUrl, txid, options.signal)
    if (transaction) reusable.set(txid, transaction)
  })
  options.signal?.throwIfAborted()
  // Cache confirmed bodies even when the recipient is shielded or ambiguous.
  await saveTransparentTxCache(options.cacheKey, reusable, options.signal).catch(error => {
    if (options.signal?.aborted) throw error
    console.warn('[TransparentHistory] Failed to persist recipient transaction cache:', error)
  })
  options.signal?.throwIfAborted()

  for (const transaction of candidates) {
    const hash = normalizeTxHash(transaction.txHash)
    const verbose = reusable.get(hash)
    if (!verbose || normalizeTxHash(verbose.txid) !== hash) continue
    const recipient = getTransparentSendRecipient(verbose, transaction.amount, ownedAddresses)
    if (recipient) recipients.set(hash, recipient)
  }
  return recipients
}
