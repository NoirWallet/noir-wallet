import type { RefObject } from 'react'
import { useTranslation } from '@/i18n'
import type { ActivityItem } from '@/core/activity'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { AssetPriceReadModel } from '@/core/prices'
import type { Network } from '@/types'
import { Tabs, TabsContent } from '../../../components/ui/tabs'
import { PageTabsList, PageTabsTrigger } from '../../../components/common/PageTabs'
import { HomeDAppList } from '../../../components/dapp/HomeDAppList'
import { HomeShieldProviders } from '../../../components/portfolio/ShieldProviderGrid'
import { MultichainPortfolioPanel } from '../../../components/portfolio/MultichainPortfolioPanel'
import { MultichainActivityPanel } from '../../../components/transaction/MultichainActivityPanel'
import { EvmActivityRecovery } from '../../../components/evm/EvmActivityRecovery'
import { ZcashSyncProgress } from '../../../components/zcash/ZcashSyncProgress'
import type { AccountRef, ConnectedDApp } from '@/core/dapp/dapp-manager'
import type {
  AccountNetworksCatalogView,
  AccountNetworksView
} from '../../../services/account-networks-client'
import type { HomeAssetDomain, HomeDefaultTab } from '../../../services/home-navigation'
import { ActivityFilter } from './activity-filter'
import { ShieldIntro } from './shield-intro'
import { V1NetworkGuide } from './v1-network-guide'

export function PortfolioTabs({
  homeTabs,
  activeTab,
  showProviders,
  showInlineSyncProgress,
  syncProgress,
  currentHeight,
  latestHeight,
  etaMs,
  currentNetwork,
  storageV2Account,
  multichainPortfolio,
  portfolioLoadStatus,
  refreshPortfolio,
  assetPrices,
  assetPriceStatus,
  balancesHidden,
  showShieldBalanceLoading,
  effectiveAccount,
  connectedDApps,
  showShieldIntro,
  showNearConfidentialSetup,
  quickShieldLabel,
  onContinueNearSetup,
  onShieldNow,
  assetDomain,
  effectiveWalletId,
  effectiveAccountId,
  onShieldForAsset,
  canMigrateZcash,
  onMoveZecToQuantumSafe,
  onSelectAsset,
  onSelectConfidentialAsset,
  onManageTokens,
  showV1NetworkGuide,
  currentWalletId,
  currentAccountId,
  onAddV1Networks,
  activityFilterAssetId,
  activityFilterLabel,
  onClearActivityFilter,
  accountCatalog,
  isShieldView,
  accountContextChanging,
  modeScopeKey,
  incognitoTransactionNetworks,
  focusTransactionId,
  onActivityClick,
  onTabChange
}: {
  readonly homeTabs: RefObject<HTMLDivElement | null>
  readonly activeTab: HomeDefaultTab
  readonly showProviders: boolean
  readonly showInlineSyncProgress: boolean
  readonly syncProgress: number
  readonly currentHeight: number
  readonly latestHeight: number
  readonly etaMs: number | null
  readonly currentNetwork: Network
  readonly storageV2Account: AccountNetworksView | null
  readonly multichainPortfolio: PortfolioReadModel | null
  readonly portfolioLoadStatus: 'loading' | 'ready' | 'error'
  readonly refreshPortfolio: (forceDiscovery?: boolean) => Promise<void>
  readonly assetPrices: AssetPriceReadModel | null
  readonly assetPriceStatus: 'loading' | 'ready' | 'error'
  readonly balancesHidden: boolean
  readonly showShieldBalanceLoading: boolean
  readonly effectiveAccount: AccountRef | null
  readonly connectedDApps: readonly ConnectedDApp[]
  readonly showShieldIntro: boolean
  readonly showNearConfidentialSetup: boolean
  readonly quickShieldLabel: string | null | undefined
  readonly onContinueNearSetup: () => void
  readonly onShieldNow: (trigger: HTMLButtonElement) => void
  readonly assetDomain: HomeAssetDomain
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly onShieldForAsset: (assetId: string) => ((trigger: HTMLButtonElement) => void) | undefined
  readonly canMigrateZcash: boolean
  readonly onMoveZecToQuantumSafe: () => void
  readonly onSelectAsset: (assetId: string, fundingSource?: string) => void
  readonly onSelectConfidentialAsset: (tokenId: string) => void
  readonly onManageTokens: () => void
  readonly showV1NetworkGuide: boolean
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly onAddV1Networks: () => void
  readonly activityFilterAssetId: string | null
  readonly activityFilterLabel: string
  readonly onClearActivityFilter: () => void
  readonly accountCatalog: AccountNetworksCatalogView | null
  readonly isShieldView: boolean
  readonly accountContextChanging: boolean
  readonly modeScopeKey: string
  readonly incognitoTransactionNetworks: AccountNetworksView['networks']
  readonly focusTransactionId: string | null
  readonly onActivityClick: (item: ActivityItem) => void
  readonly onTabChange: (value: string) => void
}) {
  const { t } = useTranslation()

  return (
    <Tabs
      ref={homeTabs}
      value={activeTab}
      onValueChange={onTabChange}
      className="relative min-h-[100cqh] w-full flex-1 gap-0"
    >
      <div className="home-portfolio-tabs sticky top-0 z-10 flex h-10 shrink-0 items-center gap-3 bg-background px-[17px]">
        <PageTabsList className="h-full flex-1 gap-9">
          <PageTabsTrigger value="assets">{t('portfolio.tokens')}</PageTabsTrigger>
          <PageTabsTrigger value={showProviders ? 'providers' : 'dapp'}>
            {t(showProviders ? 'portfolio.providers' : 'dapp.list')}
          </PageTabsTrigger>
          <PageTabsTrigger value="activity">{t('portfolio.activity')}</PageTabsTrigger>
        </PageTabsList>
        {showInlineSyncProgress && (
          <ZcashSyncProgress
            className="shrink-0"
            syncProgress={syncProgress}
            currentHeight={currentHeight}
            latestHeight={latestHeight}
            etaMs={etaMs}
          />
        )}
      </div>
      <div className="flex flex-1 flex-col">
        {showProviders ? (
          <TabsContent value="providers" className="mt-0">
            {activeTab === 'providers' && (
              <HomeShieldProviders
                network={currentNetwork}
                account={storageV2Account}
                model={multichainPortfolio}
                status={portfolioLoadStatus}
                refresh={refreshPortfolio}
                prices={assetPrices}
                pricesLoading={assetPriceStatus === 'loading'}
                balancesHidden={balancesHidden}
                loadingShieldBalances={showShieldBalanceLoading}
              />
            )}
          </TabsContent>
        ) : (
          <TabsContent value="dapp" className="mt-0">
            <HomeDAppList account={effectiveAccount} connections={connectedDApps} />
          </TabsContent>
        )}
        <TabsContent value="assets" className="mt-0 flex flex-col data-[state=inactive]:hidden">
          {showShieldIntro ? (
            <ShieldIntro
              showNearConfidentialSetup={showNearConfidentialSetup}
              quickShieldLabel={quickShieldLabel}
              onContinueNearSetup={onContinueNearSetup}
              onShieldNow={onShieldNow}
            />
          ) : (
            <MultichainPortfolioPanel
              domain={assetDomain}
              activeAccount={storageV2Account}
              walletId={effectiveWalletId}
              accountId={effectiveAccountId}
              model={multichainPortfolio}
              status={portfolioLoadStatus}
              prices={assetPrices}
              priceStatus={assetPriceStatus}
              balancesHidden={balancesHidden}
              onShieldForAsset={onShieldForAsset}
              onMoveZecToQuantumSafe={canMigrateZcash ? onMoveZecToQuantumSafe : undefined}
              onRefresh={refreshPortfolio}
              onSelectAsset={onSelectAsset}
              onSelectConfidentialAsset={onSelectConfidentialAsset}
              onManageTokens={onManageTokens}
            />
          )}
          {showV1NetworkGuide && currentWalletId && currentAccountId && (
            <V1NetworkGuide onAddNetworks={onAddV1Networks} />
          )}
        </TabsContent>

        <TabsContent value="activity" className="mt-0">
          {activityFilterAssetId && (
            <ActivityFilter label={activityFilterLabel} onClear={onClearActivityFilter} />
          )}
          <MultichainActivityPanel
            walletId={effectiveWalletId}
            accountId={effectiveAccountId}
            network={currentNetwork}
            portfolio={multichainPortfolio}
            accountNetworks={storageV2Account?.networks}
            accountCatalog={accountCatalog}
            accountMode={assetDomain === 'private' ? 'private' : 'main'}
            allExecutionModes={assetDomain === 'shield'}
            filterAssetId={activityFilterAssetId ?? undefined}
            filterDomain={assetDomain}
            showToolbar={!activityFilterAssetId}
            showStatusFilter={isShieldView}
            toolbarAction={activity =>
              !activityFilterAssetId &&
              !accountContextChanging &&
              storageV2Account?.active &&
              storageV2Account.walletId === effectiveWalletId &&
              storageV2Account.accountId === effectiveAccountId &&
              !isShieldView && (
                <EvmActivityRecovery
                  key={JSON.stringify([modeScopeKey, assetDomain])}
                  scope={{
                    keyDomainId: storageV2Account.walletId,
                    accountId: storageV2Account.accountId
                  }}
                  network={currentNetwork}
                  {...activity}
                  executionMode={assetDomain === 'private' ? 'private' : 'main'}
                  accountNetworks={
                    assetDomain === 'private'
                      ? incognitoTransactionNetworks
                      : storageV2Account.networks
                  }
                  onItemClick={onActivityClick}
                />
              )
            }
            focusTransactionId={focusTransactionId}
            onItemClick={onActivityClick}
          />
        </TabsContent>
      </div>
    </Tabs>
  )
}
