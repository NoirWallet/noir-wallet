import {
  getConfirmationFailureResultCopy,
  getConfirmedTransactionResultCopy,
  getStandardTransactionResultCopy
} from '@/core/transactions/transaction-status-copy'
import type { TransactionRecoveryAction } from '@/lib/transaction-replacement'
import type { TransactionStep } from '@/core/transactions/transaction-step'
import type { TransactionResultData } from '@/core/transactions/transaction-result'
import type { Transaction } from '@/types'

export type ZcashFailureActionKind = 'resync' | 'speed_up' | 'retry'

export function resolveZcashRecordCopy(input: {
  readonly data: Extract<TransactionResultData, { type: 'zcash' }>
  readonly resultStep: TransactionStep
  readonly resultTransaction: Transaction | undefined
}) {
  const { data, resultStep, resultTransaction } = input
  return resultStep === data.step && !resultTransaction?.failureReason
    ? undefined
    : resultStep === 'failed'
      ? getConfirmationFailureResultCopy(resultTransaction?.failureReason)
      : resultStep === 'success'
        ? getConfirmedTransactionResultCopy()
        : getStandardTransactionResultCopy(resultStep, {
            shield: resultTransaction?.type === 'shield'
          })
}

export function resolveZcashFailureActionKind(input: {
  readonly data: Extract<TransactionResultData, { type: 'zcash' }>
  readonly resultStep: TransactionStep
  readonly resultTransaction: Transaction | undefined
  readonly snapshotRecoveryTarget: unknown
  readonly recoveryAction: TransactionRecoveryAction
}): ZcashFailureActionKind | undefined {
  const isLoadingRecoveryRecord =
    input.resultStep === 'failed' &&
    !!input.data.accountKey &&
    !!input.data.transactionId &&
    input.resultTransaction?.status !== 'failed'
  if (input.resultStep !== 'failed' || isLoadingRecoveryRecord) return undefined
  if (input.snapshotRecoveryTarget) return 'resync'
  if (input.recoveryAction === 'speed_up') return 'speed_up'
  return 'retry'
}

export function resolveZcashPendingDescription(input: {
  readonly data: Extract<TransactionResultData, { type: 'zcash' }>
  readonly resultStep: TransactionStep
  readonly isSyncing: boolean
}): string | undefined {
  const { data, resultStep, isSyncing } = input
  return resultStep === 'pending'
    ? data.error ||
        (isSyncing
          ? 'Waiting for sync to complete before sending...'
          : data.customDescription ||
            'Building and broadcasting your transaction. This may take a few minutes.')
    : data.customDescription
}

export function resolveZcashOperation(input: {
  readonly data: Extract<TransactionResultData, { type: 'zcash' }>
  readonly resultTransaction: Transaction | undefined
}): 'send' | 'move' {
  return (
    input.data.operation ??
    (input.resultTransaction?.type === 'shield' || input.resultTransaction?.type === 'unshield'
      ? 'move'
      : 'send')
  )
}
