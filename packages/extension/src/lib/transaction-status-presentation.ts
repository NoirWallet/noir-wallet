import { chainFamilyForId } from '@/core/chains/registry/chain-ids'
import type {
  TransactionFailureCode,
  TransactionLifecycleStatus,
  TransactionSegmentEvidence,
  TransactionSegmentTarget
} from '@/core/transactions/domain'
import { english, type Translator } from '@/i18n/translator'

export type TransactionPresentationTone = 'success' | 'neutral' | 'warning' | 'error'

export interface LifecycleStatusPresentation {
  readonly label: string
  readonly tone: TransactionPresentationTone
}

export function getTransactionStatusToneClassName(tone: TransactionPresentationTone): string {
  switch (tone) {
    case 'success':
      return 'text-primary'
    case 'neutral':
      return 'text-muted'
    case 'warning':
    case 'error':
      return 'text-warning'
  }
}

export function getLifecycleStatusPresentation(
  input: {
    readonly status: TransactionLifecycleStatus
    readonly target?: TransactionSegmentTarget
    readonly evidence?: TransactionSegmentEvidence
    readonly failureCode?: TransactionFailureCode
    readonly reconfirming?: true
  },
  t: Translator = english
): LifecycleStatusPresentation {
  const { status, target, evidence, failureCode, reconfirming } = input
  switch (status) {
    case 'final':
      return { label: t('send.confirmedStatus'), tone: 'success' }
    case 'failed':
      if (failureCode === 'refunded') return { label: t('activity.refunded'), tone: 'success' }
      if (failureCode === 'user-rejected' || failureCode === 'cancelled') {
        return { label: t('send.cancelled'), tone: 'neutral' }
      }
      if (failureCode === 'dropped' && evidence?.replacementTransactionHash) {
        return { label: t('activity.replaced'), tone: 'neutral' }
      }
      return { label: t('activity.failed'), tone: 'error' }
    case 'broadcast':
    case 'confirming': {
      if (status === 'broadcast' && !reconfirming)
        return { label: t('send.submittedStatus'), tone: 'neutral' }
      const label = t(reconfirming ? 'activity.reconfirming' : 'send.confirmingStatus')
      return {
        label:
          target?.kind === 'onchain' &&
          chainFamilyForId(target.chainId) === 'zcash' &&
          evidence?.confirmations !== undefined &&
          evidence.requiredConfirmations !== undefined
            ? `${label} · ${evidence.confirmations}/${evidence.requiredConfirmations}`
            : label,
        tone: reconfirming ? 'warning' : 'neutral'
      }
    }
    case 'created':
    case 'prepared':
    case 'approved':
    case 'signed':
      return { label: t('activity.pending'), tone: 'neutral' }
  }
}
