import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionResult } from '@/popup/components/transaction/TransactionResult'
import type { TransactionId } from '@/core/transactions/domain'
import { getOnchainResultExitOutcome } from '@/services/activity/onchain-transaction-result'
import { ResultBody } from './components/result-body'
import { ResultFooter } from './components/result-footer'
import type { useStatus } from './hooks/use-status'
import type { buildOnchainResultView } from './utils/view'

export function PageShell({
  view,
  statusState,
  totalLabel,
  symbol,
  onDone,
  onViewActivity
}: {
  readonly view: ReturnType<typeof buildOnchainResultView>
  readonly statusState: ReturnType<typeof useStatus>
  readonly totalLabel: string
  readonly symbol: string
  readonly onDone: (outcome: ReturnType<typeof getOnchainResultExitOutcome>) => void
  readonly onViewActivity: (transactionId: TransactionId) => void
}) {
  const leave = () => onDone(getOnchainResultExitOutcome(view.status))

  return (
    <div className="page-container" data-transaction-status={view.status}>
      <PageHeader title="" />
      <TransactionResult
        status={view.presentation.resultStatus}
        title={view.presentation.title}
        description={view.resultAction === 'retry' ? undefined : view.presentation.description}
        layout="single-asset"
        onClose={leave}
        className={view.compactDetails ? 'pb-0' : undefined}
        bodyClassName={view.compactDetails ? 'mt-5' : undefined}
        footer={
          <ResultFooter
            resultAction={view.resultAction}
            explorerUrl={view.explorerUrl}
            transactionId={statusState.graph.root.id}
            onDone={leave}
            onViewActivity={onViewActivity}
          />
        }
      >
        <ResultBody
          activityView={view.activityView}
          status={view.status}
          presentationTone={view.presentation.tone}
          presentationDescription={view.presentation.description}
          presentationTitle={view.presentation.title}
          failureCode={view.failureCode}
          total={view.total}
          totalLabel={totalLabel}
          symbol={symbol}
          resultAction={view.resultAction}
          resumeError={statusState.resumeError}
          resuming={statusState.resuming}
          onResume={() => void statusState.handleResume()}
        />
      </TransactionResult>
    </div>
  )
}
