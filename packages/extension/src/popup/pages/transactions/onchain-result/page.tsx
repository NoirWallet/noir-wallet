import { useTranslation } from '@/i18n'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { TransactionId } from '@/core/transactions/domain'
import { useWalletStore } from '@/store/wallet-store'
import {
  getOnchainResultAdapter,
  type OnchainResultFamily,
  type OnchainTransferSubmission
} from '@/services/activity/onchain-result-adapters'
import { getOnchainResultExitOutcome } from '@/services/activity/onchain-transaction-result'
import { useStatus } from './hooks/use-status'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionResult } from '@/popup/components/transaction/TransactionResult'
import { ResultBody } from './components/result-body'
import { ResultFooter } from './components/result-footer'
import { buildOnchainResultView } from './utils/view'

interface OnchainTransactionResultProps {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly submission: OnchainTransferSubmission
  readonly family: OnchainResultFamily
  readonly onDone: (outcome: ReturnType<typeof getOnchainResultExitOutcome>) => void
  readonly onViewActivity: (transactionId: TransactionId) => void
}

export function OnchainTransactionResult({
  asset,
  chain,
  submission,
  family,
  onDone,
  onViewActivity
}: OnchainTransactionResultProps) {
  const { t } = useTranslation()
  const { client, feeDecimals, feeSymbol, feeLabel, totalLabel, showTotal } =
    getOnchainResultAdapter(family, chain, asset)
  const network = useWalletStore(state => state.currentNetwork)
  const statusState = useStatus({ submission, client, family, chainId: chain.chain.id })
  const view = buildOnchainResultView({
    asset,
    chain,
    status: statusState.status,
    retryEnabled: statusState.retryEnabled,
    graph: statusState.graph,
    activity: statusState.activity,
    feeDecimals,
    feeSymbol,
    feeLabel,
    showTotal,
    network,
    t
  })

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
          symbol={asset.metadata.symbol}
          resultAction={view.resultAction}
          resumeError={statusState.resumeError}
          resuming={statusState.resuming}
          onResume={() => void statusState.handleResume()}
        />
      </TransactionResult>
    </div>
  )
}
