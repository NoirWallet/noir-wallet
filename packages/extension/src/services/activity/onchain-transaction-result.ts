import {
  displayedTransactionNetworkFee,
  type TransactionFailureCode,
  type TransactionGraph,
  type TransactionIntentSnapshot,
  type TransactionLifecycleStatus,
  type TransactionSegmentEvidence,
  type TransactionSegmentTarget
} from '@/core/transactions/domain'
import { broadcastRetryFamily } from '@/core/chains/registry/transactions'
import type { SendFamily } from '@/services/send/send-family'
import {
  getLifecycleStatusPresentation,
  type TransactionPresentationTone
} from '@/lib/transaction-status-presentation'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { english, type Translator } from '@/i18n/translator'

export function canRetryOnchainResult(
  graph: TransactionGraph,
  family: SendFamily,
  chainId: string
) {
  const [origin] = graph.segments
  return (
    graph.root.status === 'signed' &&
    graph.segments.length === 1 &&
    origin?.role === 'origin' &&
    origin.status === 'signed' &&
    origin.target.kind === 'onchain' &&
    origin.target.chainId === chainId &&
    broadcastRetryFamily(chainId, origin.evidence?.transactionHash, 'result') === family
  )
}

export function getOnchainResultAction(
  status: TransactionLifecycleStatus,
  explorerUrl: string | null,
  retryEnabled: boolean
): 'retry' | 'done' | 'explorer' | 'activity' {
  if (status === 'signed') return retryEnabled ? 'retry' : 'activity'
  if (status === 'final' || status === 'failed') return 'done'
  return explorerUrl ? 'explorer' : 'activity'
}

export function getOnchainResultExitOutcome(
  status: TransactionLifecycleStatus
): 'pending' | 'final' | 'failed' {
  return status === 'final' || status === 'failed' ? status : 'pending'
}

export function getOnchainResultTotal(
  snapshot: TransactionIntentSnapshot | undefined,
  asset: { readonly id: string; readonly decimals: number }
): string | null {
  const amount = snapshot?.primaryAmount
  const fee = displayedTransactionNetworkFee(snapshot)
  if (amount?.assetId !== asset.id || fee?.assetId !== asset.id) return null
  return formatBaseUnitAmount(
    (BigInt(amount.amountRaw) + BigInt(fee.amountRaw)).toString(),
    asset.decimals
  )
}

export function resolveVisibleTransactionStatus(
  status: TransactionLifecycleStatus
): TransactionLifecycleStatus {
  return status === 'created' || status === 'prepared' || status === 'approved' ? 'signed' : status
}

export function getOnchainTransactionStatusPresentation(
  status: TransactionLifecycleStatus,
  reconfirming: boolean,
  context?: {
    readonly target?: TransactionSegmentTarget
    readonly code?: TransactionFailureCode
    readonly evidence?: TransactionSegmentEvidence
  },
  t: Translator = english
): Readonly<{
  title: string
  label: string
  description: string
  resultStatus: 'success' | 'submitted' | 'neutral' | 'failed' | 'loading' | 'warning'
  tone: TransactionPresentationTone
}> {
  const presentation = getLifecycleStatusPresentation(
    {
      status,
      target: context?.target,
      failureCode: context?.code,
      evidence: context?.evidence,
      ...(reconfirming ? { reconfirming: true as const } : {})
    },
    t
  )
  if (reconfirming && (status === 'broadcast' || status === 'confirming')) {
    return {
      title: t('send.reconfirming'),
      label: presentation.label,
      description: t('send.checkingConfirmations'),
      resultStatus: 'loading',
      tone: presentation.tone
    }
  }
  if (status === 'final') {
    return {
      title: t('send.confirmed'),
      label: presentation.label,
      description: '',
      resultStatus: 'success',
      tone: presentation.tone
    }
  }
  if (status === 'failed') {
    if (presentation.tone === 'neutral' || presentation.tone === 'success') {
      const [title, description] =
        context?.code === 'dropped'
          ? [t('send.transactionReplaced'), t('send.transactionReplacedDetail')]
          : context?.code === 'refunded'
            ? [t('send.transactionRefunded'), t('send.refundedDetail')]
            : [t('send.transactionCancelled'), t('send.cancelledDetail')]
      return {
        title,
        label: presentation.label,
        description,
        resultStatus: presentation.tone === 'success' ? 'success' : 'neutral',
        tone: presentation.tone
      }
    }
    return {
      title: t('send.notCompleted'),
      label: presentation.label,
      description: t('send.failedDetail'),
      resultStatus: 'failed',
      tone: presentation.tone
    }
  }
  if (status === 'created' || status === 'prepared' || status === 'approved') {
    return {
      title: t('send.pending'),
      label: presentation.label,
      description: t('send.pendingDetail'),
      resultStatus: 'loading',
      tone: presentation.tone
    }
  }
  if (status === 'signed') {
    return {
      title: t('send.pending'),
      label: t('send.readyToSend'),
      description: t('send.signedSaved'),
      resultStatus: 'warning',
      tone: 'warning'
    }
  }
  if (status === 'confirming') {
    return {
      title: t('send.confirming'),
      label: presentation.label,
      description: '',
      resultStatus: 'loading',
      tone: presentation.tone
    }
  }
  return {
    title: t('send.submitted'),
    label: presentation.label,
    description: t('send.awaitingConfirmation'),
    resultStatus: 'submitted',
    tone: presentation.tone
  }
}

export function getOnchainTransactionFailureLabel(
  failureCode: string | undefined,
  t: Translator
): string {
  switch (failureCode) {
    case 'expired':
      return t('send.expired')
    case 'dropped':
      return t('send.dropped')
    case 'reverted':
      return t('send.reverted')
    case 'integrity-failure':
      return t('send.verificationFailed')
    case 'cancelled':
    case 'user-rejected':
      return t('send.cancelled')
    default:
      return t('send.confirmationFailed')
  }
}
