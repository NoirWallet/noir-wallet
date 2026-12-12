import type { AccountAddresses, Nu8PaymentReview, Transaction } from '../../types/wallet.ts'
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
  synchronizeInternalTransferConfirmations,
  type ZcashConfirmation
} from '../../lib/transaction-status.ts'
import {
  applyExternalReceiveConfirmations,
  associateIncomingIntentsTransactions,
  mergeTransactionsWithWasmHistory
} from './transparent-history.ts'

type TerminalStatus = 'success' | 'failed'

export type LocalZcashActivityWrite =
  | { kind: 'discovered-history'; transactions: Transaction[] }
  | { kind: 'add'; transaction: Transaction }
  | {
      kind: 'begin-background-send'
      id: string
      nu8?: { binding: Nu8PaymentBinding; review: Nu8PaymentReview }
    }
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
  | { kind: 'broadcast'; id: string; hash: string; hashes: string[]; expiryHeight?: number }
  | {
      kind: 'worker-broadcast'
      context: ZcashTransactionContext
      walletId: string
      result: ZcashWorkerBroadcast
    }
  | {
      kind: 'history'
      wasm?: Transaction[]
      receipts: Transaction[]
      addresses?: AccountAddresses
    }
  | { kind: 'receive-confirmations'; observed: ReadonlyMap<string, number> }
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
  if (write.kind === 'discovered-history') {
    const originals = current.filter(row => !row.id.startsWith('wasm_bonsai_'))
    const known = localTxHashSet(originals)
    for (const row of originals) known.add(normalizeTxHash(row.txHash))
    const recovered = write.transactions.filter(row => !known.has(normalizeTxHash(row.txHash)))
    if (!recovered.length && originals.length === current.length) return { transactions: current }
    return {
      transactions: [...originals, ...recovered].sort(
        (left, right) => right.timestamp - left.timestamp
      )
    }
  }
  if (write.kind === 'history') {
    const indexed = new Set(
      [...(write.wasm ?? []), ...write.receipts].map(row => normalizeTxHash(row.txHash))
    )
    const merged = mergeTransactionsWithWasmHistory(
      current.filter(
        row => !row.id.startsWith('wasm_bonsai_') || !indexed.has(normalizeTxHash(row.txHash))
      ),
      write.wasm ?? [],
      write.receipts,
      write.addresses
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
        if (!record || !matchesNu8PaymentRecord(record, nu8.binding, nu8.review)) {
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
                  transaction.fromType === nu8.binding.fundingSource &&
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
        write.hashes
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
