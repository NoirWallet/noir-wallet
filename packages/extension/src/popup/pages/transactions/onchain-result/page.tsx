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
import { PageShell } from './page-shell'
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
  const { client, feeDecimals, feeSymbol, feeLabel, totalLabel } = getOnchainResultAdapter(
    family,
    chain
  )
  const showTotal = family === 'bitcoin' || asset.asset.kind === 'native'
  const network = useWalletStore(state => state.currentNetwork)
  const statusState = useStatus({ submission, client })
  const view = buildOnchainResultView({
    asset,
    chain,
    submission,
    graph: statusState.graph,
    activity: statusState.activity,
    feeDecimals,
    feeSymbol,
    feeLabel,
    showTotal,
    network,
    t
  })

  return (
    <PageShell
      view={view}
      statusState={statusState}
      totalLabel={totalLabel}
      symbol={asset.metadata.symbol}
      onDone={onDone}
      onViewActivity={onViewActivity}
    />
  )
}
