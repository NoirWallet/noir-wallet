import type { TxLookup } from '@/lib/zcash-node-rpc'
import {
  isRecoverableZcashFailure,
  normalizeZcashConfirmationTimeout
} from '@/lib/transaction-status'
import type { Transaction } from '@/types/wallet'

export function shouldRestoreZcashOriginMonitor(record: Transaction): boolean {
  const transaction = normalizeZcashConfirmationTimeout(record)
  const activeOriginType =
    transaction.type === 'send' ||
    transaction.type === 'shield' ||
    transaction.type === 'unshield' ||
    transaction.type === 'supply' ||
    transaction.type === 'swap' ||
    (transaction.type === 'receive' && transaction.confirmationDelayed === true)
  return (
    !transaction.id.startsWith('wasm_') &&
    !transaction.destinationTxHash &&
    ((activeOriginType &&
      (transaction.status === 'pending' || transaction.status === 'confirming')) ||
      isRecoverableZcashFailure(transaction)) &&
    !!transaction.txHash?.trim()
  )
}

/** Action the monitor should take for a pending tx after a single check. */
export type MonitorAction = 'confirm' | 'expire' | 'delay' | 'clear' | 'wait'

export interface MonitorDecisionInput {
  lookup: TxLookup
  minConfirmations: number
  /** Result of `isExpiredAtTip`; only meaningful for a not-found lookup. */
  expired: boolean
  elapsedMs: number
  timeoutMs: number
  /** Whether the tx is already recorded as confirmed locally. */
  confirmedInDb: boolean
}

/** True once the chain tip has moved safely past a tx's expiry height. */
export function isExpiredAtTip(
  tip: number | null,
  expiryHeight: number | undefined,
  bufferBlocks: number
): boolean {
  return (
    tip != null &&
    Number.isSafeInteger(tip) &&
    expiryHeight != null &&
    Number.isSafeInteger(expiryHeight) &&
    expiryHeight > 0 &&
    tip >= expiryHeight + bufferBlocks
  )
}

export function decideMonitorSignal(input: MonitorDecisionInput): MonitorAction {
  const { lookup, minConfirmations, expired, elapsedMs, timeoutMs, confirmedInDb } = input

  if (lookup.status === 'confirmed' && lookup.confirmations >= minConfirmations) {
    return 'confirm'
  }
  if (lookup.status === 'notfound' && expired) {
    return 'expire'
  }
  if (elapsedMs <= timeoutMs) {
    return 'wait'
  }
  if (confirmedInDb) {
    return 'clear'
  }

  return lookup.status === 'confirmed' ? 'wait' : 'delay'
}
