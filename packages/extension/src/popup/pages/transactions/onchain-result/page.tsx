import { useMemo } from 'react'
import { useTranslation } from '@/i18n'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { TransactionId } from '@/core/transactions/domain'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { TransferSubmission } from '@/services/chains/wallet-runtime-client'
import type { SendFamily } from '@/services/send/send-family'
import { buildActivityPresentationCatalog } from '@/services/activity/activity-presentation-catalog'
import { getOnchainResultExitOutcome } from '@/services/activity/onchain-transaction-result'
import { getChainAdapter } from '@/services/chains'
import { useStatus } from './hooks/use-status'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionResult } from '@/popup/components/transaction/TransactionResult'
import { ResultBody } from './components/result-body'
import { ResultFooter } from './components/result-footer'
import { buildOnchainResultView } from './utils/view'

interface OnchainTransactionResultProps {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly submission: TransferSubmission
  readonly family: SendFamily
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
  const client = getChainAdapter(family).transaction
  const network = useWalletStore(state => state.currentNetwork)
  const endpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const { assetMetadata } = useMemo(
    () => buildActivityPresentationCatalog({ network, endpointSettings, userEvmAssets: [] }),
    [network, endpointSettings]
  )
  const statusState = useStatus({ submission, client, family, chainId: chain.chain.id })
  const view = buildOnchainResultView({
    asset,
    chain,
    status: statusState.status,
    retryEnabled: statusState.retryEnabled,
    graph: statusState.graph,
    activity: statusState.activity,
    assetMetadata,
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
          totalLabel={view.totalLabel}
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
