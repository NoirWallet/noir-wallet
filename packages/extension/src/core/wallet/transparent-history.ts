import {
  ZCASH_CONFIRMATIONS,
  ZCASH_INCOMING_ACTIVITY_CONFIRMATIONS,
  ZEC_DECIMALS
} from '../../config/wallet.ts'
import { safeBig } from '../../lib/big.ts'
import { formatBaseUnitDecimalAmount } from '../../lib/number-format.ts'
import { isTransparentZcashAddress } from '../../lib/zcash-memo.ts'
import { isIntentsSettledTransaction } from '../transactions/cross-chain-transaction.ts'
import type { VerboseTransaction, VerboseTxOutput } from './transparent-history-cache.ts'
import type {
  AccountAddresses,
  AccountData,
  Network,
  Transaction,
  TransactionDetail
} from '../../types/wallet.ts'
import {
  incomingActivityHash,
  isMinedZcashHeight,
  mergeTransactionUpdate,
  mergeZcashReceiveObservation,
  synchronizeInternalTransferConfirmations,
  type ZcashConfirmation
} from '../../lib/transaction-status.ts'
import {
  isDuplicateWasmRow,
  isTransparentReceive,
  localTxHashSet,
  normalizeTxHash
} from '../../lib/tx-history-dedup.ts'

const ZATOSHIS_PER_ZEC = 10n ** BigInt(ZEC_DECIMALS)

export function externalReceivesAwaitingConfirmation(transactions: TransactionDetail[]) {
  const localHashes = localTxHashSet(transactions)
  const pending = new Map<TransactionDetail, string>()
  for (const tx of transactions) {
    const trackingActivity =
      tx.status === 'success' &&
      tx.confirmations != null &&
      tx.confirmations < ZCASH_INCOMING_ACTIVITY_CONFIRMATIONS
    const awaitingSettlement =
      tx.type === 'receive' &&
      (tx.status === 'confirming' || tx.status === 'pending') &&
      (tx.id.startsWith('wasm_') || (tx.id.startsWith('rpc_treceive_') && isTransparentReceive(tx)))
    if (!trackingActivity && !awaitingSettlement) continue
    const hash = incomingActivityHash(tx, localHashes)
    if (/^[0-9a-f]{64}$/.test(hash)) pending.set(tx, hash)
  }
  return pending
}

export interface ReceiveObservation {
  confirmations: number
  blockHeight?: number
  deferSettlement?: boolean
}

export function applyExternalReceiveConfirmations(
  transactions: Transaction[],
  observed: ReadonlyMap<string, ReceiveObservation>
): Transaction[] {
  const eligible = externalReceivesAwaitingConfirmation(transactions)
  let changed = false
  const updated = transactions.map(transaction => {
    const hash = eligible.get(transaction)
    if (!hash) return transaction
    const observation = observed.get(hash)
    if (!observation || observation.confirmations < (transaction.confirmations ?? 0))
      return transaction
    const { confirmations, blockHeight, deferSettlement } = observation
    if (transaction.type === 'receive' && blockHeight && transaction.blockHeight !== blockHeight) {
      transaction = { ...transaction, blockHeight }
      changed = true
    }
    if (transaction.status === 'success') {
      if (confirmations === transaction.confirmations) return transaction
      changed = true
      return { ...transaction, confirmations }
    }
    if (deferSettlement) return transaction
    const status = confirmations >= ZCASH_CONFIRMATIONS ? 'success' : 'confirming'
    if (
      confirmations === transaction.confirmations &&
      status === transaction.status &&
      transaction.requiredConfirmations === ZCASH_CONFIRMATIONS
    ) {
      return transaction
    }
    changed = true
    return mergeZcashReceiveObservation(transaction, {
      ...transaction,
      status,
      confirmations,
      requiredConfirmations: ZCASH_CONFIRMATIONS
    })
  })
  return changed ? updated : transactions
}

function outputValueToAddress(output: VerboseTxOutput | undefined, address: string): bigint {
  if (!output?.scriptPubKey?.addresses?.includes(address)) return 0n
  return BigInt(output.valueZat ?? 0)
}

/**
 * Net zatoshis the address gained in a transaction: outputs paying the address
 * minus inputs spending the address's own UTXOs (resolved via prevout txs),
 * so send-with-change transactions are not misread as receives.
 */
export function computeNetReceivedZatoshis(
  tx: VerboseTransaction,
  prevoutTxs: ReadonlyMap<string, VerboseTransaction>,
  address: string
): bigint {
  const received = (tx.vout ?? []).reduce(
    (sum, output) => sum + outputValueToAddress(output, address),
    0n
  )
  const spent = (tx.vin ?? []).reduce((sum, input) => {
    if (!input.txid || input.vout == null) return sum
    const prevout = prevoutTxs.get(input.txid)?.vout?.[input.vout]
    return sum + outputValueToAddress(prevout, address)
  }, 0n)

  return received - spent
}

export function receiptProgress(confirmations: number) {
  return {
    status:
      confirmations === 0
        ? 'pending'
        : confirmations >= ZCASH_CONFIRMATIONS
          ? 'success'
          : 'confirming',
    confirmations,
    requiredConfirmations: ZCASH_CONFIRMATIONS
  } as const
}

export function mapVerboseTransactionToReceive(
  tx: VerboseTransaction,
  prevoutTxs: ReadonlyMap<string, VerboseTransaction>,
  account: AccountData,
  network: Network,
  confirmationHint = 0
): Transaction | null {
  const address = account.addresses.transparent
  if (!address || !tx.txid) return null

  const amount = computeNetReceivedZatoshis(tx, prevoutTxs, address)
  if (amount <= 0n) return null

  const blockTimeSec = tx.blocktime ?? tx.time

  return {
    id: `rpc_treceive_${tx.txid}`,
    txHash: tx.txid,
    ...(isMinedZcashHeight(tx.height) ? { blockHeight: tx.height } : {}),
    ...receiptProgress(Math.max(0, tx.confirmations ?? 0, confirmationHint)),
    type: 'receive',
    amount: formatBaseUnitDecimalAmount(amount, ZEC_DECIMALS),
    to: address,
    from: '',
    fromType: 'transparent',
    fee: '0',
    timestamp: blockTimeSec ? blockTimeSec * 1000 : Date.now(),
    network
  }
}

export function getTransparentSendRecipient(
  transaction: VerboseTransaction,
  amount: string,
  ownedAddresses: ReadonlySet<string>
): string | undefined {
  const amountZatoshis = safeBig(amount).times(ZATOSHIS_PER_ZEC.toString())
  if (amountZatoshis.lte(0) || !amountZatoshis.mod(1).eq(0)) return undefined
  if (!Array.isArray(transaction.vout)) return undefined

  const destinations = new Map<string, bigint>()
  for (const output of transaction.vout) {
    const value = output?.valueZat
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined
    if (value === 0) continue
    const addresses = output.scriptPubKey?.addresses
    if (
      !Array.isArray(addresses) ||
      addresses.length !== 1 ||
      typeof addresses[0] !== 'string' ||
      !isTransparentZcashAddress(addresses[0])
    ) {
      return undefined
    }
    const address = addresses[0]
    if (ownedAddresses.has(address)) continue
    destinations.set(address, (destinations.get(address) ?? 0n) + BigInt(value))
  }

  if (destinations.size !== 1) return undefined
  const [destination] = destinations
  if (!destination || destination[1] !== BigInt(amountZatoshis.toFixed(0))) return undefined
  return destination[0]
}

export function mergeTransactionsWithWasmHistory(
  currentTransactions: TransactionDetail[],
  wasmTransactions: TransactionDetail[],
  transparentReceives: Transaction[],
  accountAddresses?: AccountAddresses,
  scannedHeight?: number
): { transactions: Transaction[]; newWasmTransactionCount: number } {
  const walletHistoryByHash = new Map<string, TransactionDetail>()
  for (const transaction of wasmTransactions) {
    const hash = normalizeTxHash(transaction.txHash)
    if (hash) walletHistoryByHash.set(hash, transaction)
  }
  const refreshedCurrentTransactions = currentTransactions.map(transaction => {
    const intentsOrigin = isIntentsSettledTransaction(transaction.type)
    if (
      !intentsOrigin &&
      transaction.type !== 'send' &&
      transaction.type !== 'shield' &&
      transaction.type !== 'unshield'
    ) {
      return transaction
    }

    const walletHistory = walletHistoryByHash.get(normalizeTxHash(transaction.txHash))
    if (!walletHistory || walletHistory.network !== transaction.network) return transaction

    const localOrigin = !transaction.id.startsWith('wasm_')
    const withExpiry =
      localOrigin &&
      walletHistory.expiryHeight &&
      walletHistory.expiryHeight !== transaction.expiryHeight
        ? { ...transaction, expiryHeight: walletHistory.expiryHeight }
        : transaction
    if (intentsOrigin || (localOrigin && walletHistory.status === 'failed')) return withExpiry

    const confirmation: ZcashConfirmation | undefined =
      walletHistory.status === 'success' && walletHistory.confirmations != null
        ? { txHash: walletHistory.txHash, confirmations: walletHistory.confirmations }
        : undefined
    const shieldedOutput = transaction.type === 'shield' && walletHistory.type === 'shield'
    const transparentOutput = transaction.type === 'unshield' && isTransparentReceive(walletHistory)
    const observedShieldOutput =
      shieldedOutput && walletHistory.status !== 'failed' && safeBig(walletHistory.amount).gt(0)
    const localSend = localOrigin && transaction.type === 'send'
    if (
      localSend &&
      walletHistory.status === 'pending' &&
      (transaction.status === 'success' ||
        (transaction.blockHeight &&
          scannedHeight != null &&
          scannedHeight < transaction.blockHeight))
    ) {
      return withExpiry
    }
    const sameBlock =
      localSend && transaction.blockHeight && transaction.blockHeight === walletHistory.blockHeight
    return mergeTransactionUpdate(
      withExpiry,
      {
        status: walletHistory.status,
        ...(localSend && (walletHistory.blockHeight || transaction.blockHeight)
          ? { blockHeight: walletHistory.blockHeight }
          : {}),
        confirmations: sameBlock
          ? Math.max(transaction.confirmations ?? 0, walletHistory.confirmations ?? 0)
          : walletHistory.confirmations,
        requiredConfirmations: walletHistory.requiredConfirmations,
        amount: shieldedOutput
          ? safeBig(walletHistory.amount)
              .plus(walletHistory.fee ?? 0)
              .toFixed()
          : transaction.amount,
        ...(observedShieldOutput || (transparentOutput && walletHistory.status === 'success')
          ? { settledSelfTransferAmount: walletHistory.amount }
          : {})
      },
      confirmation
    )
  })
  const currentById = new Map(refreshedCurrentTransactions.map(tx => [tx.id, tx]))
  const localShieldRecipients = new Map<string, string>()
  for (const transaction of refreshedCurrentTransactions) {
    if (
      transaction.type === 'send' &&
      transaction.fromType !== 'shielded' &&
      !transaction.id.startsWith('wasm_') &&
      transaction.txHash &&
      transaction.to &&
      (transaction.to === accountAddresses?.shielded ||
        transaction.to === accountAddresses?.fullUnified)
    ) {
      localShieldRecipients.set(
        `${transaction.network}:${normalizeTxHash(transaction.txHash)}`,
        transaction.to
      )
    }
  }
  const observedShieldReceiptKeys = new Set(
    wasmTransactions
      .filter(transaction => transaction.type === 'receive' && transaction.fromType === 'shielded')
      .map(transaction => `${transaction.network}:${normalizeTxHash(transaction.txHash)}`)
  )
  const reconciledWasmTransactions = wasmTransactions.map(wasmTransaction => {
    const key = `${wasmTransaction.network}:${normalizeTxHash(wasmTransaction.txHash)}`
    const recipient = localShieldRecipients.get(key)
    const transaction: Transaction =
      wasmTransaction.type === 'shield' &&
      wasmTransaction.status !== 'failed' &&
      safeBig(wasmTransaction.amount).gt(0) &&
      recipient &&
      !observedShieldReceiptKeys.has(key)
        ? { ...wasmTransaction, type: 'receive', fromType: 'shielded', to: recipient, fee: '0' }
        : wasmTransaction
    const current = currentById.get(transaction.id)
    if (!current) {
      return {
        ...transaction,
        timestamp: transaction.timestamp > 0 ? transaction.timestamp : Date.now()
      }
    }
    const observation = {
      ...transaction,
      timestamp: transaction.timestamp > 0 ? transaction.timestamp : current.timestamp,
      to: transaction.to || (current.type === transaction.type ? current.to : '')
    }
    if (current.type === 'receive' && transaction.type === 'receive') {
      return mergeZcashReceiveObservation(current, observation)
    }
    const confirmation: ZcashConfirmation | undefined =
      transaction.status === 'success' && transaction.confirmations != null
        ? { txHash: transaction.txHash, confirmations: transaction.confirmations }
        : undefined
    return mergeTransactionUpdate(current, observation, confirmation)
  })
  const localHashes = localTxHashSet(refreshedCurrentTransactions)
  const newWasmTransactions = reconciledWasmTransactions.filter(
    tx => !isDuplicateWasmRow(tx, localHashes)
  )
  const newWasmIds = new Set(newWasmTransactions.map(tx => tx.id))
  for (const row of newWasmTransactions) currentById.set(row.id, row)
  const preservedTransactions = refreshedCurrentTransactions.filter(tx => {
    if (isDuplicateWasmRow(tx, localHashes)) return false
    if (!tx.id.startsWith('wasm_')) return true
    if (tx.type === 'send') {
      const indexed = currentById.get(`wasm_${normalizeTxHash(tx.txHash)}`)
      if (indexed?.type === 'send' && indexed.id !== tx.id) return false
    }
    return !newWasmIds.has(tx.id)
  })
  const transactions = mergeTransactionsWithTransparentReceives(
    [...preservedTransactions, ...newWasmTransactions],
    transparentReceives
  )

  return {
    transactions: synchronizeInternalTransferConfirmations(transactions),
    newWasmTransactionCount: newWasmTransactions.length
  }
}

export function mergeTransactionsWithTransparentReceives(
  existingTransactions: Transaction[],
  transparentReceives: Transaction[]
): Transaction[] {
  const receiptsById = new Map<string, Transaction>()
  const preservedTransactions: Transaction[] = []
  for (const transaction of [...existingTransactions, ...transparentReceives]) {
    if (!normalizeTxHash(transaction.txHash) || transaction.type !== 'receive') {
      preservedTransactions.push(transaction)
      continue
    }
    const previous = receiptsById.get(transaction.id)
    receiptsById.set(
      transaction.id,
      previous ? mergeZcashReceiveObservation(previous, transaction) : transaction
    )
  }
  const transactionScopedReceipts = new Map<string, Transaction>()
  for (const transaction of receiptsById.values()) {
    const hash = normalizeTxHash(transaction.txHash)
    const id = transaction.id.toLowerCase()
    if (
      !isTransparentReceive(transaction) ||
      (id !== `wasm_${hash}` && id !== `rpc_treceive_${hash}`)
    ) {
      preservedTransactions.push(transaction)
      continue
    }
    const key = JSON.stringify([transaction.network, hash, transaction.to, transaction.amount])
    const existing = transactionScopedReceipts.get(key)
    if (!existing) {
      transactionScopedReceipts.set(key, transaction)
      continue
    }
    const [previous, observed] =
      existing.id.startsWith('rpc_treceive_') && transaction.id.startsWith('wasm_')
        ? [transaction, existing]
        : [existing, transaction]
    transactionScopedReceipts.set(
      key,
      mergeZcashReceiveObservation(
        previous,
        previous.status === 'failed' ? { ...observed, id: previous.id } : observed
      )
    )
  }
  return [...preservedTransactions, ...transactionScopedReceipts.values()].sort(
    (left, right) => right.timestamp - left.timestamp
  )
}

export function associateIncomingIntentsTransactions(transactions: Transaction[]): Transaction[] {
  const depositsByHash = new Map<string, string | null>()
  for (const entry of transactions) {
    if (entry.type !== 'swap' || !entry.depositAddress) continue
    const hash = entry.destinationTxHash
    if (!hash) continue
    const normalized = normalizeTxHash(hash)
    const existing = depositsByHash.get(normalized)
    depositsByHash.set(
      normalized,
      existing === undefined || existing === entry.depositAddress ? entry.depositAddress : null
    )
  }
  return transactions.map(transaction => {
    if (transaction.type !== 'receive' || transaction.depositAddress) return transaction
    const depositAddress = depositsByHash.get(normalizeTxHash(transaction.txHash))
    return depositAddress ? { ...transaction, depositAddress } : transaction
  })
}
