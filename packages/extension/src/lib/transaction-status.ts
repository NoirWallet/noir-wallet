import { ZCASH_CONFIRMATIONS } from '../config/wallet.ts'
import type { Transaction, TransactionStatus } from '../types/wallet.ts'
import { normalizeTxHash } from './tx-history-dedup.ts'

export interface ConfirmationState {
  status: TransactionStatus
  failureReason?: Transaction['failureReason']
  confirmations?: number
  requiredConfirmations?: number
}

export interface ZcashConfirmation {
  txHash: string
  confirmations: number
}

export function incomingActivityHash(transaction: Transaction, localHashes: ReadonlySet<string>) {
  if (transaction.type === 'withdraw' || transaction.type === 'claim') {
    return normalizeTxHash(transaction.destinationTxHash)
  }
  if (transaction.type !== 'receive' || transaction.depositAddress) return ''
  const hash = normalizeTxHash(transaction.txHash)
  return localHashes.has(hash) ? '' : hash
}

export function getZcashConfirmationHeight(state: {
  currentHeight: number
  latestHeight: number
}): number {
  const currentHeight =
    Number.isSafeInteger(state.currentHeight) && state.currentHeight > 0 ? state.currentHeight : 0
  const latestHeight =
    Number.isSafeInteger(state.latestHeight) && state.latestHeight > 0 ? state.latestHeight : 0
  return Math.max(currentHeight, latestHeight)
}

export function isRecoverableZcashFailure(
  transaction: Pick<Transaction, 'id' | 'type' | 'status' | 'txHash'>
): boolean {
  return (
    !transaction.id.startsWith('wasm_') &&
    transaction.status === 'failed' &&
    (transaction.type === 'send' ||
      transaction.type === 'shield' ||
      transaction.type === 'receive' ||
      transaction.type === 'unshield') &&
    !!normalizeTxHash(transaction.txHash)
  )
}

export function resolveMinedTransactionStatus(
  status: string,
  minedHeight: number | null | undefined,
  chainTip: number,
  scannedHeight: number = chainTip
): ConfirmationState {
  if (status === 'expired') return { status: 'failed', failureReason: 'expired' }
  if (status !== 'mined') return { status: 'pending' }

  const requiredConfirmations = ZCASH_CONFIRMATIONS
  if (!minedHeight || minedHeight <= 0 || chainTip <= 0) {
    return { status: 'confirming', requiredConfirmations }
  }

  const confirmations = Math.max(0, chainTip - minedHeight + 1)
  return {
    status:
      confirmations >= requiredConfirmations && scannedHeight >= chainTip
        ? 'success'
        : 'confirming',
    confirmations,
    requiredConfirmations
  }
}

export function mergeTransactionUpdate(
  transaction: Transaction,
  updates: Partial<Transaction>,
  confirmation?: ZcashConfirmation
): Transaction {
  const currentHash = normalizeTxHash(transaction.txHash)
  const updatedHash = normalizeTxHash(updates.txHash)
  const confirmedHash = normalizeTxHash(confirmation?.txHash)
  if (
    transaction.status === 'failed' &&
    updates.status === 'success' &&
    isRecoverableZcashFailure(transaction) &&
    confirmation &&
    confirmedHash &&
    (currentHash || updatedHash) === confirmedHash &&
    (!updatedHash || updatedHash === confirmedHash) &&
    Number.isSafeInteger(confirmation.confirmations) &&
    confirmation.confirmations >= ZCASH_CONFIRMATIONS
  ) {
    const { failureReason: _failureReason, ...recovered } = { ...transaction, ...updates }
    return {
      ...recovered,
      status: 'success',
      confirmations: confirmation.confirmations,
      requiredConfirmations: ZCASH_CONFIRMATIONS,
      notified: false
    }
  }

  // Pollers may finish out of order. Preserve finality while still accepting
  // neutral metadata such as destination hashes needed for history deduplication.
  const nextStatus = updates.status
  const isTerminal = transaction.status === 'success' || transaction.status === 'failed'
  const changesTerminalStatus = nextStatus != null && nextStatus !== transaction.status

  if (isTerminal && changesTerminalStatus) {
    const {
      status: _ignoredStatus,
      notified: _ignoredNotified,
      failureReason: _ignoredFailureReason,
      memo: _ignoredMemo,
      ...safeUpdates
    } = updates
    return { ...transaction, ...safeUpdates }
  }

  return { ...transaction, ...updates }
}

export function isMinedZcashHeight(height: number | undefined): height is number {
  return height != null && Number.isSafeInteger(height) && height > 0 && height < 0xffffffff
}

export function mergeZcashReceiveObservation(
  transaction: Transaction,
  observation: Transaction
): Transaction {
  if (
    transaction.type !== 'receive' ||
    observation.type !== 'receive' ||
    !normalizeTxHash(transaction.txHash) ||
    normalizeTxHash(transaction.txHash) !== normalizeTxHash(observation.txHash)
  ) {
    return observation
  }

  const confirmations = observation.confirmations ?? 0
  if (
    transaction.status === 'failed' &&
    (observation.status !== 'success' ||
      !Number.isSafeInteger(confirmations) ||
      confirmations < ZCASH_CONFIRMATIONS)
  ) {
    return transaction
  }

  const preserveConfirmation =
    (transaction.status === 'success' && observation.status !== 'success') ||
    ((transaction.status === 'success' || transaction.status === 'confirming') &&
      (observation.status === 'success' || observation.status === 'confirming') &&
      confirmations < (transaction.confirmations ?? 0))

  return mergeTransactionUpdate(
    transaction,
    {
      ...observation,
      ...(isMinedZcashHeight(transaction.blockHeight) &&
      (preserveConfirmation || !isMinedZcashHeight(observation.blockHeight))
        ? { blockHeight: transaction.blockHeight }
        : {}),
      ...(transaction.depositAddress ? { depositAddress: transaction.depositAddress } : {}),
      ...(preserveConfirmation
        ? {
            confirmations: transaction.confirmations,
            requiredConfirmations: transaction.requiredConfirmations
          }
        : {})
    },
    observation.status === 'success' ? { txHash: observation.txHash, confirmations } : undefined
  )
}

export function synchronizeInternalTransferConfirmations(
  transactions: Transaction[]
): Transaction[] {
  const sendConfirmationsByHash = new Map<string, number>()
  const unsettledSendHashes = new Set<string>()

  for (const transaction of transactions) {
    if (
      (transaction.type !== 'send' && transaction.type !== 'unshield') ||
      transaction.id.startsWith('wasm_') ||
      (transaction.status !== 'confirming' && transaction.status !== 'success')
    ) {
      continue
    }

    const txHash = normalizeTxHash(transaction.txHash)
    if (!txHash) continue
    if (transaction.status === 'confirming') unsettledSendHashes.add(txHash)

    const confirmations = transaction.confirmations ?? 0
    if (confirmations <= 0) continue

    sendConfirmationsByHash.set(
      txHash,
      Math.max(sendConfirmationsByHash.get(txHash) ?? 0, confirmations)
    )
  }

  if (sendConfirmationsByHash.size === 0) return transactions

  return transactions.map(transaction => {
    const txHash = normalizeTxHash(transaction.txHash)
    const confirmationHint = sendConfirmationsByHash.get(txHash)
    if (confirmationHint == null) return transaction

    if (transaction.type === 'send' && !transaction.id.startsWith('wasm_')) {
      return mergeTransactionUpdate(transaction, {
        status: transaction.status === 'success' ? 'success' : 'confirming',
        confirmations: confirmationHint,
        requiredConfirmations: ZCASH_CONFIRMATIONS
      })
    }

    if (transaction.type !== 'receive') return transaction

    const confirmations = Math.max(transaction.confirmations ?? 0, confirmationHint)

    return mergeTransactionUpdate(transaction, {
      status:
        !unsettledSendHashes.has(txHash) && confirmations >= ZCASH_CONFIRMATIONS
          ? 'success'
          : 'confirming',
      confirmations,
      requiredConfirmations: ZCASH_CONFIRMATIONS
    })
  })
}
