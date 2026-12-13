import type {
  TransactionFailureCode,
  TransactionLifecycleStatus,
  TransactionSegmentEvidence
} from '@/core/transactions/domain'
import {
  getLifecycleStatusPresentation,
  type TransactionPresentationTone
} from '@/lib/transaction-status-presentation'
import { formatBaseUnitAmount } from '@/lib/number-format'

export const RETRY_TRANSFER_NOTICE = 'Check your connection and try again.'

export function getOnchainResultAction(
  status: TransactionLifecycleStatus,
  explorerUrl: string | null
): 'retry' | 'done' | 'explorer' | 'activity' {
  if (status === 'signed') return 'retry'
  if (status === 'final' || status === 'failed') return 'done'
  return explorerUrl ? 'explorer' : 'activity'
}

export function getOnchainResultExitOutcome(
  status: TransactionLifecycleStatus
): 'pending' | 'final' | 'failed' {
  return status === 'final' || status === 'failed' ? status : 'pending'
}

export function getOnchainResultTotal(
  amountRaw: string,
  feeRaw: string,
  decimals: number,
  showTotal: boolean
): string | null {
  return showTotal
    ? formatBaseUnitAmount((BigInt(amountRaw) + BigInt(feeRaw)).toString(), decimals)
    : null
}

export function resolveVisibleTransactionStatus(
  status: TransactionLifecycleStatus
): TransactionLifecycleStatus {
  return status === 'created' || status === 'prepared' || status === 'approved' ? 'signed' : status
}

export function getOnchainTransactionStatusPresentation(
  status: TransactionLifecycleStatus,
  reconfirming: boolean,
  failure?: {
    readonly code?: TransactionFailureCode
    readonly evidence?: TransactionSegmentEvidence
  }
): Readonly<{
  title: string
  label: string
  description: string
  resultStatus: 'success' | 'submitted' | 'neutral' | 'failed' | 'loading' | 'warning'
  tone: TransactionPresentationTone
}> {
  const presentation = getLifecycleStatusPresentation({
    status,
    failureCode: failure?.code,
    evidence: failure?.evidence,
    ...(reconfirming ? { reconfirming: true as const } : {})
  })
  if (reconfirming && (status === 'broadcast' || status === 'confirming')) {
    return {
      title: 'Reconfirming Transaction',
      label: presentation.label,
      description: 'Checking confirmations again. No action needed.',
      resultStatus: 'loading',
      tone: presentation.tone
    }
  }
  if (status === 'final') {
    return {
      title: 'Transaction Confirmed',
      label: presentation.label,
      description: '',
      resultStatus: 'success',
      tone: presentation.tone
    }
  }
  if (status === 'failed') {
    if (presentation.tone === 'neutral' || presentation.tone === 'success') {
      return {
        title: `Transaction ${presentation.label}`,
        label: presentation.label,
        description:
          presentation.label === 'Replaced'
            ? 'Another transaction took its place.'
            : presentation.label === 'Refunded'
              ? 'The transfer was refunded.'
              : 'This transfer was cancelled.',
        resultStatus: presentation.tone === 'success' ? 'success' : 'neutral',
        tone: presentation.tone
      }
    }
    return {
      title: 'Transaction not completed',
      label: presentation.label,
      description: 'The network could not complete this transfer.',
      resultStatus: 'failed',
      tone: presentation.tone
    }
  }
  if (status === 'created' || status === 'prepared' || status === 'approved') {
    return {
      title: 'Transaction Pending',
      label: presentation.label,
      description: 'The wallet is preparing this transaction.',
      resultStatus: 'loading',
      tone: presentation.tone
    }
  }
  if (status === 'signed') {
    return {
      title: 'Transaction Pending',
      label: 'Ready to send',
      description: 'Your signed transaction is saved.',
      resultStatus: 'warning',
      tone: 'warning'
    }
  }
  if (status === 'confirming') {
    return {
      title: 'Confirming Transaction',
      label: presentation.label,
      description: '',
      resultStatus: 'loading',
      tone: presentation.tone
    }
  }
  return {
    title: 'Transaction Submitted',
    label: presentation.label,
    description: 'Waiting for network confirmation.',
    resultStatus: 'submitted',
    tone: presentation.tone
  }
}

export function getOnchainTransactionFailureLabel(failureCode?: string): string {
  switch (failureCode) {
    case 'expired':
      return 'Expired before confirmation'
    case 'dropped':
      return 'Dropped by the network'
    case 'reverted':
      return 'The network reversed the transaction'
    case 'integrity-failure':
      return 'Could not verify the transaction details'
    case 'cancelled':
    case 'user-rejected':
      return 'Cancelled'
    default:
      return 'Could not be confirmed'
  }
}
