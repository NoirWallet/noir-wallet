import type { AccountAddresses, Transaction, TransactionDetail } from '../../types/wallet.ts'
import type { ZcashTransactionContext } from '../worker/types.ts'
import { matchesNu8PaymentRecord, type Nu8PaymentBinding } from '../zcash/nu8-payment.ts'
import { isDuplicateWasmRow, localTxHashSet, normalizeTxHash } from '../../lib/tx-history-dedup.ts'
import {
  applyTransactionBroadcast,
  applyZcashWorkerBroadcast,
  type ZcashWorkerBroadcast
} from '../../lib/transaction-replacement.ts'
import {
  mergeTransactionUpdate,
  mergeZcashReceiveObservation,
  synchronizeInternalTransferConfirmations,
  type ZcashConfirmation
} from '../../lib/transaction-status.ts'
import {
  applyExternalReceiveConfirmations,
  associateIncomingIntentsTransactions,
  mergeTransactionsWithWasmHistory,
  type ReceiveObservation
} from './transparent-history.ts'

type TerminalStatus = 'success' | 'failed'

export type LocalZcashActivityWrite =
  | { kind: 'discovered-history'; transactions: TransactionDetail[] }
  | { kind: 'add'; transaction: Transaction }
  | { kind: 'begin-background-send'; id: string; nu8?: Nu8PaymentBinding }
  | { kind: 'discard-unsubmitted-send'; id: string }
  | {
      kind: 'update'
      id: string
      updates: Partial<Transaction>
      onlyIfUnsubmitted?: boolean
    }
  | {
      kind: 'terminal'
      id: string
      updates: Partial<Transaction> & { status: TerminalStatus }
      confirmation?: ZcashConfirmation
    }
  | { kind: 'notified'; id: string; status: TerminalStatus }
  | {
      kind: 'broadcast'
      id: string
      hash: string
      hashes: string[]
      expiryHeight?: number
      submissionUnknown?: true
    }
  | {
      kind: 'worker-broadcast'
      context: ZcashTransactionContext
      walletId: string
      result: ZcashWorkerBroadcast
    }
  | {
      kind: 'history'
      wasm?: TransactionDetail[]
      scannedHeight?: number
      receipts: Transaction[]
      addresses?: AccountAddresses
    }
  | { kind: 'receive-confirmations'; observed: ReadonlyMap<string, ReceiveObservation> }
  | {
      kind: 'recipients'
      addresses: ReadonlyMap<string, string>
      originalAmounts: ReadonlyMap<string, string>
    }

function updateRows(
  current: Transaction[],
  update: (transaction: Transaction) => Transaction
): Transaction[] {
  const next = current.map(update)
  return next.every((transaction, index) => transaction === current[index]) ? current : next
}

function isUnsubmittedSendPlaceholder(transaction: Transaction): boolean {
  return (
    transaction.status === 'pending' &&
    !transaction.txHash &&
    !transaction.chainHashes?.length &&
    !transaction.destinationTxHash
  )
}

export function applyLocalZcashActivityWrite(
  current: Transaction[],
  write: LocalZcashActivityWrite
): { transactions: Transaction[]; newWasmTransactionCount?: number } {
  if (write.kind === 'history' || write.kind === 'discovered-history') {
    let rows = current
    if (write.kind === 'discovered-history') {
      const previous = new Map<string, TransactionDetail>()
      rows = []
      for (const row of current) {
        if (row.id.startsWith('wasm_bonsai_')) previous.set(row.id, row)
        else rows.push(row)
      }
      for (const row of write.transactions) {
        const known = previous.get(row.id)
        rows.push(
          known && known.blockHeight === row.blockHeight
            ? mergeZcashReceiveObservation(known, row)
            : row
        )
      }
    }
    const history = write.kind === 'history' ? write : undefined
    const merged = mergeTransactionsWithWasmHistory(
      rows,
      history?.wasm ?? [],
      history?.receipts ?? [],
      history?.addresses,
      history?.scannedHeight
    )
    return { ...merged, transactions: associateIncomingIntentsTransactions(merged.transactions) }
  }

  let next: Transaction[]
  switch (write.kind) {
    case 'add':
      if (current.some(transaction => transaction.id === write.transaction.id)) {
        throw new Error('Transaction ID already exists')
      }
      next = [...current, write.transaction]
      break
    case 'begin-background-send': {
      const { nu8 } = write
      if (nu8) {
        const record = current.find(transaction => transaction.id === write.id)
        if (!record || !matchesNu8PaymentRecord(record, nu8)) {
          throw new Error('NU8 payment does not match the reviewed transaction.')
        }
        if (
          current.some(
            transaction =>
              transaction.id !== write.id &&
              transaction.backgroundSendStarted &&
              transaction.nu8 &&
              transaction.status !== 'failed' &&
              (transaction.nu8.quoteId === nu8.review.quoteId ||
                (!transaction.txHash &&
                  transaction.fromType === nu8.fundingSource &&
                  transaction.nu8.sourceAddress === nu8.review.sourceAddress))
          )
        ) {
          throw new Error('A transaction for this review or source has already been submitted.')
        }
      }
      return {
        transactions: updateRows(current, transaction =>
          transaction.id === write.id &&
          Boolean(transaction.nu8) === Boolean(nu8) &&
          isUnsubmittedSendPlaceholder(transaction) &&
          !transaction.backgroundSendStarted
            ? { ...transaction, backgroundSendStarted: true }
            : transaction
        )
      }
    }
    case 'discard-unsubmitted-send': {
      const placeholder = current.find(transaction => transaction.id === write.id)
      return {
        transactions:
          placeholder?.backgroundSendStarted && isUnsubmittedSendPlaceholder(placeholder)
            ? current.filter(transaction => transaction !== placeholder)
            : current
      }
    }
    case 'update':
    case 'terminal':
      next = updateRows(current, transaction => {
        if (transaction.id !== write.id) return transaction
        if (
          write.kind === 'update' &&
          write.onlyIfUnsubmitted &&
          (transaction.txHash || transaction.backgroundSendStarted)
        ) {
          return transaction
        }
        const { id: _id, network: _network, txHash, ...updates } = write.updates
        const evidence = !transaction.txHash && txHash ? { ...updates, txHash } : updates
        const merged = mergeTransactionUpdate(
          transaction,
          evidence,
          write.kind === 'terminal' ? write.confirmation : undefined
        )
        if (transaction.nu8) {
          const { nu8, to, from, fromType, fee, amount, memo, quoteBinding } = transaction
          Object.assign(merged, { nu8, to, from, fromType, fee, amount, memo, quoteBinding })
        }
        return (Object.keys(evidence) as (keyof Transaction)[]).every(
          key => merged[key] === transaction[key]
        )
          ? transaction
          : merged
      })
      break
    case 'notified':
      return {
        transactions: updateRows(current, transaction =>
          transaction.id === write.id &&
          transaction.status === write.status &&
          !transaction.notified
            ? { ...transaction, notified: true }
            : transaction
        )
      }
    case 'broadcast':
      next = applyTransactionBroadcast(
        current,
        write.id,
        write.hash,
        write.expiryHeight,
        write.hashes,
        write.submissionUnknown
      )
      break
    case 'worker-broadcast':
      next = applyZcashWorkerBroadcast(current, write.context, write.walletId, write.result)
      break
    case 'receive-confirmations':
      next = applyExternalReceiveConfirmations(current, write.observed)
      break
    case 'recipients':
      next = updateRows(current, transaction => {
        if (transaction.type !== 'send' || transaction.to) return transaction
        const hash = normalizeTxHash(transaction.txHash)
        if (write.originalAmounts.get(hash) !== transaction.amount) return transaction
        const to = write.addresses.get(hash)
        return to ? { ...transaction, to } : transaction
      })
      break
  }

  if (next === current) return { transactions: current }
  const synchronized = synchronizeInternalTransferConfirmations(next)
  const localHashes = localTxHashSet(synchronized)
  return {
    transactions: synchronized.filter(transaction => !isDuplicateWasmRow(transaction, localHashes))
  }
}
