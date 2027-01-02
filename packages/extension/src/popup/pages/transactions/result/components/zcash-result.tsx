import { PageHeader } from '@/popup/components/common/PageHeader'
import { StandardTransactionResult } from '@/popup/components/transaction/StandardTransactionResult'
import type { useActions } from '../hooks/use-actions'
import type { useScope } from '../hooks/use-scope'
import {
  resolveZcashFailureActionKind,
  resolveZcashOperation,
  resolveZcashPendingDescription,
  resolveZcashRecordCopy
} from '../utils/zcash'

export function ZcashResult({
  scope,
  actions
}: {
  readonly scope: ReturnType<typeof useScope>
  readonly actions: ReturnType<typeof useActions>
}) {
  const data = scope.data
  if (data?.type !== 'zcash') return null

  const recordCopy = resolveZcashRecordCopy({
    data,
    resultStep: scope.resultStep,
    resultTransaction: scope.resultTransaction
  })
  const failureActionKind = resolveZcashFailureActionKind({
    data,
    resultStep: scope.resultStep,
    resultTransaction: scope.resultTransaction,
    snapshotRecoveryTarget: scope.snapshotRecoveryTarget,
    recoveryAction: scope.recoveryAction
  })
  const failureAction =
    failureActionKind === 'resync'
      ? { label: 'Resync Zcash', onClick: actions.handleSnapshotRecovery }
      : failureActionKind === 'speed_up'
        ? { label: 'Speed Up', onClick: actions.handleSpeedUp }
        : failureActionKind === 'retry'
          ? { label: 'Retry', onClick: actions.handleRetry, retry: true }
          : undefined
  const pendingDescription = resolveZcashPendingDescription({
    data,
    resultStep: scope.resultStep,
    isSyncing: scope.isSyncing
  })

  return (
    <div className="page-container">
      <PageHeader title="" />
      <StandardTransactionResult
        activityView={scope.resultActivityView}
        step={scope.resultStep}
        phaseLayout={data.operation === 'send'}
        operation={resolveZcashOperation({ data, resultTransaction: scope.resultTransaction })}
        amount={data.amount}
        fromAddress={data.fromAddress}
        toAddress={data.toAddress}
        txHash={scope.resultView?.txHash}
        timestamp={scope.resultView?.timestamp}
        error={data.error}
        resultCopy={recordCopy}
        customTitle={data.customTitle}
        customDescription={pendingDescription}
        showFrom={data.showFrom}
        showTo={data.showTo}
        showTxHash={data.showTxHash}
        showTime={data.showTime}
        extraDetails={data.extraDetails}
        failureAction={failureAction}
        onDone={actions.handleDone}
        onCancel={scope.resultStep === 'failed' ? actions.handleCancel : undefined}
      />
      {actions.speedUpSheet}
    </div>
  )
}
