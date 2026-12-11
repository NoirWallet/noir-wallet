import type { TxFailureReason } from './wallet'
import type { ZcashPreBroadcastError } from '../core/zcash/transfer-result'

export interface ZcashTxCompletedMessage {
  type: 'activity/completed'
  chain: 'zcash'
  accountKey: string
  transactionId: string
  txHash?: string
  error?: string
  errorCode?: ZcashPreBroadcastError['code']
  completionPending?: boolean
}

export interface TransactionStatusUpdatedMessage {
  type: 'activity/status'
  accountKey: string
  transactionId: string
  status: 'pending' | 'success' | 'failed'
  failureReason?: TxFailureReason
}

export function isTransactionStatusUpdatedMessage(
  value: unknown
): value is TransactionStatusUpdatedMessage {
  if (!value || typeof value !== 'object') return false

  const message = value as Record<string, unknown>
  const validStatus =
    message.status === 'pending' || message.status === 'success' || message.status === 'failed'
  const validFailureReason =
    message.failureReason == null ||
    message.failureReason === 'expired' ||
    message.failureReason === 'timeout'
  const validStatusReasonPair = message.status === 'failed' || message.failureReason == null

  return (
    message.type === 'activity/status' &&
    typeof message.accountKey === 'string' &&
    typeof message.transactionId === 'string' &&
    validStatus &&
    validFailureReason &&
    validStatusReasonPair
  )
}
