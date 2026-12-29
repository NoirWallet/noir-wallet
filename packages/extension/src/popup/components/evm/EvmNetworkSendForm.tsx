import { availableUsdPrice } from '@/popup/pages/send/utils/available-usd-price'
import { buildEvmSendDepositPath, resolveEvmDraftRecipient } from '@/services/send/evm-send-routing'
import { ListSkeleton } from '../ui/skeleton'
import { TransactionNotice } from '../transaction/TransactionNotice'
import type { RegisteredNetworkSendFormProps } from '../transaction/network-send-form-shared'
import { EvmSendAdapter } from './EvmSendAdapter'

export function EvmNetworkSendForm({
  flow,
  selection,
  active,
  onSelectAsset
}: RegisteredNetworkSendFormProps) {
  if (!flow.visibleModel || flow.requestedSourceMode === 'private') return null
  const assetId = selection.asset.asset.id
  return flow.formCatalogAccount ? (
    <EvmSendAdapter
      active={active}
      walletMode="public"
      catalogAccount={flow.formCatalogAccount}
      catalog={flow.accountCatalog}
      onSelectAsset={onSelectAsset}
      onSelectShield={(recipient, amount) =>
        flow.switchSource('shield', assetId, recipient, selection.chain.chain.id, amount)
      }
      shieldModeRequest={flow.shieldModeRequest}
      onOpenDestinationNetworks={() => flow.requestDestinationCache(attempt => attempt + 1)}
      destinationNetworks={flow.destinationNetworks}
      onSelectDestinationNetwork={flow.selectDestinationNetwork}
      selection={selection}
      portfolio={flow.visibleModel}
      priceUsd={availableUsdPrice(selection.asset, flow.assetPrices)}
      sourceMode="main"
      onFundPrivate={
        flow.canFundPrivate ? () => flow.navigate(buildEvmSendDepositPath(assetId)) : undefined
      }
      initialRecipient={resolveEvmDraftRecipient(
        flow.currentSession.publicRecipient,
        flow.returnDraft?.recipient
      )}
      initialAmount={flow.returnDraft?.amount ?? flow.currentSession.publicAmount}
      initialDraft={flow.publicPrivateDraft ?? undefined}
      onSubmitted={value => flow.setSubmission({ family: 'evm', value })}
    />
  ) : (
    <div className="px-4 py-6">
      {flow.accountCatalogLoading ? (
        <ListSkeleton rows={1} label={flow.t('portfolio.loadingAccount')} />
      ) : (
        <TransactionNotice
          message={flow.t('portfolio.accountLoadFailed')}
          onRetry={() => void flow.refreshAccountCatalog()}
        />
      )}
    </div>
  )
}
