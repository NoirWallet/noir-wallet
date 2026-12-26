import { useTranslation } from '@/i18n'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { InlineError } from '@/popup/components/common/InlineError'
import { ActivityTransactionBody } from '@/popup/components/transaction/ActivityTransactionBody'
import { TransactionResultDetailRow } from '@/popup/components/transaction/TransactionResult'
import type { ActivityTransactionView } from '@/services/activity/activity-transaction-model'
import { getOnchainTransactionFailureLabel } from '@/services/activity/onchain-transaction-result'
import type { TransactionFailureCode, TransactionLifecycleStatus } from '@/core/transactions/domain'

export function ResultBody({
  activityView,
  status,
  presentationTone,
  presentationDescription,
  presentationTitle,
  failureCode,
  total,
  totalLabel,
  symbol,
  resultAction,
  resumeError,
  resuming,
  onResume
}: {
  readonly activityView: ActivityTransactionView
  readonly status: TransactionLifecycleStatus
  readonly presentationTone: string
  readonly presentationDescription: string
  readonly presentationTitle: string
  readonly failureCode?: TransactionFailureCode
  readonly total: string | null
  readonly totalLabel: string
  readonly symbol: string
  readonly resultAction: 'retry' | 'done' | 'explorer' | 'activity'
  readonly resumeError: boolean
  readonly resuming: boolean
  readonly onResume: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="w-full">
      <ActivityTransactionBody view={activityView} showAmountsAsDetails />
      {status === 'failed' && presentationTone === 'error' && (
        <TransactionResultDetailRow label={t('send.failureReason')}>
          {getOnchainTransactionFailureLabel(failureCode, t)}
        </TransactionResultDetailRow>
      )}
      {total && (
        <TransactionResultDetailRow label={totalLabel}>
          <AmountDisplay value={total} symbol={symbol} />
        </TransactionResultDetailRow>
      )}

      {resultAction === 'retry' ? (
        <InlineError
          className="mt-3"
          message={
            resumeError
              ? t('send.retryBroadcastFailed')
              : presentationDescription || presentationTitle
          }
          onRetry={onResume}
          retrying={resuming}
          retryLabel={t('send.retryBroadcast')}
          tone={resumeError || presentationTone === 'error' ? 'error' : 'warning'}
        />
      ) : (
        resumeError && (
          <p role="alert" className="mt-3 text-center text-xs text-danger">
            {t('send.retryBroadcastFailed')}
          </p>
        )
      )}
    </div>
  )
}
