import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatSymbol } from '@/lib/format'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { CopyToast } from '@/popup/components/common/CopyToast'
import { PrivateAddressWarningDialog } from '@/popup/components/account/PrivateAddressWarningDialog'
import { Tabs, TabsContent } from '@/popup/components/ui/tabs'
import { DETAIL_MODES } from './utils/domain'
import { TokenDetails, TokenInfo } from './components/token-info'
import { DomainTabs } from './components/domain-tabs'
import { AssetSummary } from './components/asset-summary'
import { ActionRow } from './components/action-row'
import { AccountBalances } from './components/account-balances'
import { PublicZcashBalanceRows, ZcashBalances } from './components/zcash-balances'
import { BitcoinAccount } from './components/bitcoin-account'
import { LendingBanner } from './components/lending-banner'
import { PendingBalance } from './components/pending-balance'
import { MarketSection } from './components/market-section'
import { ActivitySection } from './components/activity-section'
import { Loading } from './components/loading'
import { Unavailable } from './components/unavailable'
import { useActions } from './hooks/use-actions'
import { useBalances } from './hooks/use-balances'
import { useScope, type ReadyAssetDetailScope } from './hooks/use-scope'

function isReadyScope(scope: ReturnType<typeof useScope>): scope is ReadyAssetDetailScope {
  return scope.kind === 'ready' && Boolean(scope.asset && scope.chain)
}

export function AssetDetail() {
  const { t } = useTranslation()
  const scope = useScope()
  const balances = useBalances(scope)
  const actions = useActions(scope, balances)

  if (scope.kind === 'loading') return <Loading />
  if (!isReadyScope(scope) || !balances.display) {
    return <Unavailable refreshFailed={scope.refreshFailed} onRetry={scope.retry} />
  }
  const { asset, chain } = scope

  if (scope.route.view === 'info') {
    return <TokenInfo asset={asset} chain={chain} info={balances.tokenInfo} actions={actions} />
  }

  return (
    <Tabs
      className="page-container gap-0"
      value={balances.detailMode}
      onValueChange={nextMode => {
        const mode = DETAIL_MODES.find(({ value }) => value === nextMode)
        if (mode) actions.selectDetailMode(mode.value)
      }}
    >
      <CopyToast
        show={actions.showToast}
        error={actions.copyFailed}
        message={t('portfolio.addressCopied')}
      />
      <PrivateAddressWarningDialog
        address={actions.privateCopyAddress}
        onClose={actions.closePrivateCopy}
        onConfirm={actions.confirmPrivateCopy}
      />
      <PageHeader
        title={formatSymbol(asset.metadata.symbol)}
        showBack
        onBack={actions.goBack}
        action={{
          ariaLabel: t('portfolio.tokenDetails'),
          icon: <Icon icon="lucide:ellipsis-vertical" width={19} height={19} />,
          onClick: actions.openTokenInfo
        }}
      />

      <DomainTabs
        modes={balances.detailModes}
        availableDomains={balances.categories?.domains}
        confidentialOnly={Boolean(scope.confidentialOnlyDetail)}
      />

      <TabsContent value={balances.detailMode} className="page-content pb-5 pt-0">
        <AssetSummary asset={asset} {...balances.summary} />

        <ActionRow scope={scope} balances={balances} actions={actions} />

        {balances.splitPublicZcashDetail && (
          <section className="py-2" aria-label={t('portfolio.zcashBalanceBreakdown')}>
            <PublicZcashBalanceRows balances={balances} actions={actions} />
          </section>
        )}

        {balances.lendingRate && (
          <LendingBanner
            url={balances.lendingRate.url}
            apr={balances.lendingRate.apr}
            isZcashAsset={balances.isZcashAsset}
            asset={asset}
          />
        )}

        {balances.detailMode === 'all' &&
          (chain.chain.family === 'evm' || chain.chain.family === 'near') && (
            <AccountBalances
              asset={asset}
              balances={balances}
              actions={actions}
              privateAddress={scope.privateNetwork?.privateExecutionAddress}
              loadingConfidentialBalance={scope.loadingConfidentialBalance}
            />
          )}

        {balances.bitcoinCatalog && (
          <BitcoinAccount
            addressType={balances.bitcoinCatalog.activeAddressType}
            hardware={scope.interactionRequired}
            switching={actions.bitcoinAccountSwitching}
            error={actions.bitcoinAccountError}
            onOpenAddresses={actions.openAddressList}
            onChange={actions.handleBitcoinAccountChange}
          />
        )}

        {balances.isZcashAsset && (balances.isTotalDetail || balances.detailMode === 'shield') && (
          <ZcashBalances scope={scope} balances={balances} actions={actions} />
        )}

        <MarketSection {...balances.market} />

        {balances.detailMode === 'all' && balances.hasPendingBalance && !balances.isZcashAsset && (
          <PendingBalance asset={asset} pending={balances.display.pending} />
        )}

        <section className="space-y-2 border-t border-border py-4">
          <h2 className="text-sm font-semibold">{t('portfolio.tokenDetails')}</h2>
          <TokenDetails
            asset={asset}
            chain={chain}
            contractAddress={balances.tokenInfo.contractAddress}
            actions={actions}
          />
        </section>

        {balances.detailMode !== 'all' && (
          <ActivitySection
            scope={scope}
            balances={balances}
            onItemClick={actions.handleActivityClick}
          />
        )}
      </TabsContent>
    </Tabs>
  )
}
