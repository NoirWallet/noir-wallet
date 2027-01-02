import { useRef } from 'react'
import { useTranslation } from '@/i18n'
import type { useHomeScrollPosition } from '../../../hooks/useHomeScrollPosition'
import { Tabs, TabsContent } from '../../../components/ui/tabs'
import { PageTabsList, PageTabsTrigger } from '../../../components/common/PageTabs'
import { HomeDAppList } from '../../../components/dapp/HomeDAppList'
import { HomeShieldProviders } from '../../../components/portfolio/ShieldProviderGrid'
import { MultichainPortfolioPanel } from '../../../components/portfolio/MultichainPortfolioPanel'
import { MultichainActivityPanel } from '../../../components/transaction/MultichainActivityPanel'
import { EvmActivityRecovery } from '../../../components/evm/EvmActivityRecovery'
import { ZcashSyncProgress } from '../../../components/zcash/ZcashSyncProgress'
import type { useActions } from '../hooks/use-actions'
import type { useDappMode } from '../hooks/use-dapp-mode'
import type { useIncognito } from '../hooks/use-incognito'
import type { HomePortfolio } from '../hooks/use-portfolio'
import type { useRouteSync } from '../hooks/use-route-sync'
import type { useScope } from '../hooks/use-scope'
import { clearHomeActivityAssetFilter, homeTabPath } from '../utils/home-navigation'
import { ActivityFilter } from './activity-filter'
import { ShieldIntro } from './shield-intro'
import { V1NetworkGuide } from './v1-network-guide'

export function PortfolioTabs({
  scroll,
  route,
  scope,
  activityAccountCatalog,
  incognito,
  portfolio,
  connectedDApps,
  assetActions,
  onActivityClick
}: {
  readonly scroll: ReturnType<typeof useHomeScrollPosition>
  readonly route: ReturnType<typeof useRouteSync>
  readonly scope: ReturnType<typeof useScope>
  readonly activityAccountCatalog: ReturnType<typeof useScope>['accountCatalog']
  readonly incognito: Pick<
    ReturnType<typeof useIncognito>,
    'assetDomain' | 'isShieldView' | 'incognito'
  >
  readonly portfolio: HomePortfolio
  readonly connectedDApps: ReturnType<typeof useDappMode>['connectedDApps']
  readonly assetActions: ReturnType<typeof useActions>['assets']
  readonly onActivityClick: ReturnType<typeof useActions>['handleMultichainActivityClick']
}) {
  const { t } = useTranslation()
  const homeTabs = useRef<HTMLDivElement>(null)
  const { navigate, location, activeTab, activityFilterAssetId } = route
  const {
    storageV2Account,
    effectiveWalletId,
    effectiveAccountId,
    currentWalletId,
    currentAccountId
  } = scope
  const { assetDomain, isShieldView } = incognito
  const { assets, quickShield, sync } = portfolio
  const accountMode = assetDomain === 'private' ? 'private' : 'main'
  const activityFilterAsset = activityFilterAssetId
    ? assets.model?.assets.find(asset => asset.asset.id === activityFilterAssetId)
    : undefined

  const onTabChange = (value: string) => {
    if (value !== 'assets' && value !== 'explore' && value !== 'providers' && value !== 'activity')
      return
    if (value !== 'activity') route.setFocusTransactionId(null)
    const path = homeTabPath(location.search, value)
    if (path === `${location.pathname}${location.search}`) return
    const region = scroll.region.current
    const tabs = homeTabs.current
    if (region && tabs) {
      const distanceToTabs = tabs.getBoundingClientRect().top - region.getBoundingClientRect().top
      scroll.nextPosition.current = region.scrollTop + Math.min(0, distanceToTabs)
    }
    navigate.replace(path)
  }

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
          {isShieldView && (
            <PageTabsTrigger value="providers">{t('portfolio.providers')}</PageTabsTrigger>
          )}
          <PageTabsTrigger value="activity">{t('portfolio.activity')}</PageTabsTrigger>
          {!isShieldView && <PageTabsTrigger value="explore">{t('dapp.explore')}</PageTabsTrigger>}
        </PageTabsList>
        {sync && <ZcashSyncProgress className="shrink-0" {...sync} />}
      </div>
      <div inert={scope.accountContextChanging} className="flex flex-1 flex-col">
        {isShieldView ? (
          <TabsContent value="providers" className="mt-0">
            {activeTab === 'providers' && (
              <HomeShieldProviders
                network={scope.currentNetwork}
                account={storageV2Account}
                {...assets}
                refresh={portfolio.refreshPortfolio}
                pricesLoading={portfolio.assetPriceStatus === 'loading'}
                loadingShieldBalances={portfolio.showShieldBalanceLoading}
              />
            )}
          </TabsContent>
        ) : (
          <TabsContent value="explore" className="mt-0">
            <HomeDAppList account={scope.effectiveAccount} connections={connectedDApps} />
          </TabsContent>
        )}
        <TabsContent value="assets" className="mt-0 flex flex-col data-[state=inactive]:hidden">
          {portfolio.showShieldIntro ? (
            <ShieldIntro
              showNearConfidentialSetup={portfolio.showNearConfidentialSetup}
              quickShieldLabel={quickShield.label}
              onContinueNearSetup={() => void portfolio.refreshShieldBalances(true).catch(() => {})}
              onShieldNow={quickShield.onOpen}
            />
          ) : (
            <MultichainPortfolioPanel
              domain={assetDomain}
              activeAccount={storageV2Account}
              walletId={effectiveWalletId}
              accountId={effectiveAccountId}
              {...assets}
              {...assetActions}
              priceStatus={portfolio.assetPriceStatus}
              onShieldForAsset={quickShield.onShieldForAsset}
              onRefresh={portfolio.refreshPortfolio}
            />
          )}
          {scope.showV1NetworkGuide && currentWalletId && currentAccountId && (
            <V1NetworkGuide
              onAddNetworks={() =>
                navigate.navigate(
                  `/account-networks?walletId=${encodeURIComponent(currentWalletId)}&accountId=${encodeURIComponent(currentAccountId)}&guide=v1`
                )
              }
            />
          )}
        </TabsContent>

        <TabsContent value="activity" className="mt-0">
          {activityFilterAssetId && (
            <ActivityFilter
              label={activityFilterAsset?.metadata.symbol ?? t('portfolio.asset')}
              onClear={() => navigate.replace(clearHomeActivityAssetFilter(location.search))}
            />
          )}
          <MultichainActivityPanel
            walletId={effectiveWalletId}
            accountId={effectiveAccountId}
            network={scope.currentNetwork}
            portfolio={assets.model}
            accountNetworks={storageV2Account?.networks}
            accountCatalog={activityAccountCatalog}
            accountMode={accountMode}
            allExecutionModes={isShieldView}
            filterAssetId={activityFilterAssetId ?? undefined}
            filterDomain={assetDomain}
            showToolbar={!activityFilterAssetId}
            showStatusFilter={isShieldView}
            toolbarAction={activity =>
              !activityFilterAssetId &&
              !scope.accountContextChanging &&
              storageV2Account?.active &&
              storageV2Account.walletId === effectiveWalletId &&
              storageV2Account.accountId === effectiveAccountId &&
              !isShieldView && (
                <EvmActivityRecovery
                  key={JSON.stringify([scope.modeScopeKey, assetDomain])}
                  scope={{
                    keyDomainId: storageV2Account.walletId,
                    accountId: storageV2Account.accountId
                  }}
                  network={scope.currentNetwork}
                  {...activity}
                  executionMode={accountMode}
                  accountNetworks={
                    assetDomain === 'private'
                      ? incognito.incognito.transactionNetworks
                      : storageV2Account.networks
                  }
                  onItemClick={onActivityClick}
                />
              )
            }
            focusTransactionId={route.focusTransactionId}
            onItemClick={onActivityClick}
          />
        </TabsContent>
      </div>
    </Tabs>
  )
}
