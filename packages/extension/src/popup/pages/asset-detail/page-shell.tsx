import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatSymbol } from '@/lib/format'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { CopyToast } from '@/popup/components/common/CopyToast'
import { PrivateAddressWarningDialog } from '@/popup/components/account/PrivateAddressWarningDialog'
import { Tabs, TabsContent } from '@/popup/components/ui/tabs'
import { DETAIL_MODES } from './utils/domain'
import { isAssetDetailInfoView } from './utils/route'
import { TokenInfo } from './components/token-info'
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
import type { AssetDetailActions } from './hooks/use-actions'
import type { AssetDetailBalances } from './hooks/use-balances'
import type { ReadyAssetDetailScope } from './hooks/use-scope'

export function PageShell({
  scope,
  balances,
  actions
}: {
  readonly scope: ReadyAssetDetailScope
  readonly balances: AssetDetailBalances
  readonly actions: AssetDetailActions
}) {
  const { t } = useTranslation()
  const { asset, chain } = scope

  if (isAssetDetailInfoView(scope.route.view)) {
    return (
      <TokenInfo
        asset={asset}
        chain={chain}
        preferredBitcoinAddress={balances.preferredBitcoinAddress}
        contractAddress={balances.contractAddress}
        explorerUrl={balances.explorerUrl}
        showToast={actions.showToast}
        copyFailed={actions.copyFailed}
        isCopied={actions.isCopied}
        canReceive={balances.canReceive}
        onBack={actions.goBack}
        onCopyBitcoin={address => void actions.copyToClipboard(address, 'bitcoin-address')}
        onReceive={() => actions.handleReceive()}
        onCopyContract={address => void actions.copyToClipboard(address, 'contract-address')}
      />
    )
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
        <AssetSummary
          asset={asset}
          chainAlias={balances.chainAlias}
          isZcashAsset={balances.isZcashAsset}
          confidentialOnly={Boolean(scope.confidentialOnlyDetail)}
          displayRaw={balances.displayRaw}
          detailAmount={balances.detailAmount}
          detailBalanceLoading={balances.detailBalanceLoading}
          detailFiat={balances.detailFiat}
          priceStatus={scope.priceStatus}
        />

        <ActionRow
          detailMode={balances.detailMode}
          canMovePrivate={scope.canMovePrivate}
          canSwapPrivate={balances.canSwapPrivate}
          canUseNearConfidential={scope.canUseNearConfidential}
          confidentialOnly={Boolean(scope.confidentialOnlyDetail)}
          nativeCanSendShield={balances.nativeZcash.canSendShield}
          nativeCanReceive={balances.nativeZcash.canReceive}
          nativeCanShield={balances.nativeZcash.canShield}
          canSwapNativeZec={balances.canSwapNativeZec}
          canSend={balances.canSend}
          canReceive={balances.canReceive}
          canSwap={balances.canSwap}
          publicSourceUnavailable={balances.publicSourceUnavailable}
          hasConfidentialCapability={scope.hasConfidentialCapability}
          nearConfidentialAuthorized={scope.nearConfidentialAuthorized}
          chainFamily={chain.chain.family}
          isZcashAsset={balances.isZcashAsset}
          hasFundingSource={scope.searchParams.has('fundingSource')}
          publicSource={balances.publicSource}
          nearKeyUnsupported={scope.nearKeyUnsupported}
          walletId={scope.effectiveWalletId}
          accountId={scope.effectiveAccountId}
          hasEd25519Key={scope.nearMessageKey?.ed25519KeyOnDevice === true}
          onPrivateTransfer={actions.handlePrivateTransfer}
          onSwap={actions.handleSwap}
          onShieldAction={actions.handleShieldAction}
          onSend={source => actions.handleSend('public', source)}
          onReceive={source => actions.handleReceive(source)}
          onShieldFunds={actions.handleShieldFunds}
        />

        {balances.splitPublicZcashDetail && (
          <section className="py-2" aria-label={t('portfolio.zcashBalanceBreakdown')}>
            <PublicZcashBalanceRows
              balances={balances}
              actions={actions}
              isTotalDetail={balances.isTotalDetail}
              onCopy={actions.copyAddress}
            />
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
              onCopy={actions.copyAddress}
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
          <ZcashBalances
            asset={asset}
            scope={scope}
            balances={balances}
            actions={actions}
            shieldedAddress={
              balances.accountNetwork?.addresses.find(address => address.privacy === 'shielded')
                ?.value
            }
            onCopy={actions.copyAddress}
          />
        )}

        {(balances.historyStatus !== 'unsupported' || balances.quote) && (
          <MarketSection
            points={balances.visibleHistory?.points ?? null}
            range={balances.historyRange}
            historyStatus={balances.historyStatus}
            priceStatus={scope.priceStatus}
            priceUsd={balances.quote?.priceUsd}
            formattedChange={balances.formattedChange}
            changeDirection={balances.changeDirection}
            priceAsOf={
              balances.quote?.freshness === 'stale' ? balances.quote.sourceUpdatedAt : undefined
            }
            historyRanges={balances.historyRanges}
            onRangeChange={balances.setHistoryRange}
            onRetry={balances.retryHistory}
          />
        )}

        {balances.detailMode === 'all' &&
          balances.hasPendingBalance &&
          !balances.isZcashAsset &&
          balances.display && <PendingBalance asset={asset} pending={balances.display.pending} />}

        {balances.detailMode !== 'all' && (
          <ActivitySection
            walletId={scope.effectiveWalletId}
            accountId={scope.effectiveAccountId}
            network={scope.currentNetwork}
            portfolio={scope.model}
            accountNetworks={scope.storageV2Account?.networks}
            filterAssetId={asset.asset.id}
            filterDomain={balances.activityFilterDomain}
            showStatusFilter={balances.detailMode === 'shield'}
            historyUrl={balances.historyUrl}
            splitPublicZcashDetail={balances.splitPublicZcashDetail}
            transparentLabel={balances.zcashFundingLabels.transparent}
            onItemClick={item => void actions.handleActivityClick(item)}
          />
        )}
      </TabsContent>
    </Tabs>
  )
}
