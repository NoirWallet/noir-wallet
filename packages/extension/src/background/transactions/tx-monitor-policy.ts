import type { TxLookup } from '@/infrastructure/chains/zcash/zcash-node-rpc'
import { isRecoverableZcashFailure } from '@/lib/transaction-status'
import type { Transaction } from '@/types/wallet'

export function shouldRestoreZcashOriginMonitor(
  transaction: Pick<Transaction, 'id' | 'type' | 'status' | 'txHash'>
): boolean {
  const activeOriginType =
    transaction.type === 'send' ||
    transaction.type === 'shield' ||
    transaction.type === 'unshield' ||
    transaction.type === 'supply' ||
    transaction.type === 'swap'
  return (
    !transaction.id.startsWith('wasm_') &&
    ((activeOriginType &&
      (transaction.status === 'pending' || transaction.status === 'confirming')) ||
      isRecoverableZcashFailure(transaction)) &&
    !!transaction.txHash?.trim()
  )
}

/** Action the monitor should take for a pending tx after a single check. */
export type MonitorAction = 'confirm' | 'expire' | 'clear' | 'wait'

export interface MonitorDecisionInput {
  lookup: TxLookup
  minConfirmations: number
  /** Result of `isExpiredAtTip`; only meaningful for a not-found lookup. */
  expired: boolean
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
    expiryHeight != null &&
    Number.isSafeInteger(expiryHeight) &&
    expiryHeight > 0 &&
    tip >= expiryHeight + bufferBlocks
  )
}

export function decideMonitorSignal(input: MonitorDecisionInput): MonitorAction {
  const { lookup, minConfirmations, expired, confirmedInDb } = input

  if (lookup.status === 'confirmed' && lookup.confirmations >= minConfirmations) {
    return 'confirm'
  }
  if (confirmedInDb) {
    return 'clear'
  }
  return lookup.status === 'notfound' && expired ? 'expire' : 'wait'
}
