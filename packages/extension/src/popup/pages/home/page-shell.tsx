import { useRef } from 'react'
import { useTranslation } from '@/i18n'
import { defaultProvider } from '@/config/private-transport'
import { resolveConfidentialDetailAssetId } from '@/core/portfolio/near-confidential-holdings'
import { HomeBalanceOverview } from '../../components/portfolio/HomeBalanceOverview'
import { TaskWalletsHomeRow } from '../../components/portfolio/TaskWalletsHomeRow'
import { InlineError } from '../../components/common/InlineError'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import { ExtensionUpdateBanner } from '../../components/shell/ExtensionUpdateBanner'
import { HomeAdBanner } from '../../components/shell/HomeAdBanner'
import { TransportIntroSheet } from '../../components/shell/TransportIntroSheet'
import { useHomeScrollPosition } from '../../hooks/useHomeScrollPosition'
import type { useAccountSwitch } from '../../hooks/useAccountSwitch'
import { useLocation, useNavigate } from '../../provider/Router'
import { addIncognitoNetworkPath } from '@/services/account/account-network-presentation'
import { getHomePublicZecValues } from '@/services/portfolio/home-asset-breakdown'
import { clearHomeActivityAssetFilter, homeTabPath } from './utils/home-navigation'
import {
  migrationEntryState,
  migrationPath
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { ActionRow } from './components/action-row'
import { DappConnectionBars } from './components/dapp-connection-bars'
import { Header } from './components/header'
import { PortfolioTabs } from './components/portfolio-tabs'
import type { useActions } from './hooks/use-actions'
import type { useDappMode } from './hooks/use-dapp-mode'
import type { useIncognito } from './hooks/use-incognito'
import type { usePortfolio } from './hooks/use-portfolio'
import type { useRouteSync } from './hooks/use-route-sync'
import type { useScope } from './hooks/use-scope'

export function PageShell({
  switchingTo,
  onSwitchAccount,
  scope,
  route,
  incognito,
  portfolio,
  dappMode,
  actions
}: {
  readonly switchingTo: ReturnType<typeof useAccountSwitch>['switchingTo']
  readonly onSwitchAccount: ReturnType<typeof useAccountSwitch>['onSwitchAccount']
  readonly scope: ReturnType<typeof useScope>
  readonly route: ReturnType<typeof useRouteSync>
  readonly incognito: ReturnType<typeof useIncognito>
  readonly portfolio: ReturnType<typeof usePortfolio>
  readonly dappMode: ReturnType<typeof useDappMode>
  readonly actions: ReturnType<typeof useActions>
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const homeTabs = useRef<HTMLDivElement>(null)
  const { region: homeScrollRegion, nextPosition: nextHomeScrollPosition } = useHomeScrollPosition(
    location.key,
    scope.modeScopeKey
  )
  const activityFilterAsset = route.activityFilterAssetId
    ? portfolio.multichainPortfolio?.assets.find(
        asset => asset.asset.id === route.activityFilterAssetId
      )
    : undefined
  const activityFilterLabel = activityFilterAsset?.metadata.symbol ?? t('portfolio.asset')
  const darkDAppBar = incognito.assetDomain !== 'public'
  const addFamily = incognito.addFamily
  const effectiveWalletId = scope.effectiveWalletId
  const effectiveAccountId = scope.effectiveAccountId
  const currentWalletId = scope.currentWalletId
  const currentAccountId = scope.currentAccountId

  return (
    <div
      className="page-container min-h-0 overflow-hidden"
      data-home-domain={incognito.assetDomain}
    >
      {defaultProvider && <TransportIntroSheet eligible={Boolean(scope.currentWallet)} />}
      <ExtensionUpdateBanner inert={Boolean(switchingTo)} />
      <Header
        scopeKey={scope.modeScopeKey}
        switching={Boolean(switchingTo)}
        onSwitchAccount={onSwitchAccount}
        accountName={scope.accountDisplayName}
        total={portfolio.balanceDisplay.totals.all}
        totalPartial={portfolio.balanceDisplay.partial.all}
        portfolioValues={portfolio.portfolioValues}
        balances={incognito.balances}
        assetPrices={portfolio.assetPrices}
        network={portfolio.network}
        balancesHidden={portfolio.balancesHidden}
        accountIdentity={scope.effectiveAccount}
        accountCatalog={switchingTo ? null : scope.accountCatalog}
        publicAccountCatalog={switchingTo?.catalog ?? scope.publicAccountCatalog}
        accountCatalogError={scope.accountNetworksError}
        defaultEvmMode={incognito.walletMode}
        className="min-w-0"
        modeActionsReady={dappMode.modeActionsReady}
        modeSwitchPending={dappMode.modeSwitchPending}
        showGasStationEntry={scope.showGasStationEntry}
        onDAppClick={dappMode.handleDAppClick}
      />

      <div
        ref={homeScrollRegion}
        inert={Boolean(switchingTo)}
        data-testid="home-scroll-container"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-pt-10 [container-type:size]"
      >
        <div className="home-balance-header shrink-0 overflow-hidden rounded-b-[20px]">
          <HomeBalanceOverview
            key={scope.modeScopeKey}
            domain={incognito.assetDomain}
            display={portfolio.balanceDisplay}
            publicZecValues={getHomePublicZecValues(
              portfolio.multichainPortfolio,
              portfolio.assetPrices
            )}
            showIncognito={
              incognito.incognitoEnabled ||
              incognito.incognito.canSetup ||
              Boolean(incognito.addFamily)
            }
            hidden={portfolio.balancesHidden}
            incognitoEnabled={incognito.incognitoEnabled}
            onAddIncognitoNetwork={
              addFamily && effectiveWalletId && effectiveAccountId
                ? () =>
                    navigate.navigate(
                      addIncognitoNetworkPath(effectiveWalletId, effectiveAccountId, addFamily)
                    )
                : undefined
            }
            onEnableIncognito={
              incognito.presentation.canStartSetup ? incognito.incognitoSetup.complete : undefined
            }
            autoOpenIncognitoSetup={
              incognito.resumeIncognitoSetup && incognito.presentation.canStartSetup
            }
            modeSelectionDisabled={
              scope.accountContextChanging || !scope.effectiveAccountId || !scope.effectiveWalletId
            }
            quickShieldLabel={
              !portfolio.shieldPortfolioEmpty && portfolio.quickShield.eligible
                ? (portfolio.quickShield.label ?? t('portfolio.assets'))
                : undefined
            }
            onQuickShield={portfolio.quickShield.onOpen}
            shieldEmpty={portfolio.shieldPortfolioEmpty}
            onExploreShieldProviders={() =>
              navigate.replace(homeTabPath(location.search, 'providers'))
            }
            onToggleHidden={() => portfolio.setBalancesHidden(!portfolio.balancesHidden)}
            onSelect={incognito.selectAssetDomain}
          />
        </div>

        {portfolio.taskWalletsSummary && (
          <TaskWalletsHomeRow
            summary={portfolio.taskWalletsSummary}
            hidden={portfolio.balancesHidden}
            onOpen={actions.openTaskWorkbench}
          />
        )}

        <div
          data-testid="home-mode-content"
          data-wallet-palette={incognito.assetDomain === 'public' ? 'public' : undefined}
          className="home-mode-content flex min-h-0 flex-1 flex-col bg-background pt-5 text-foreground"
        >
          {scope.accountNetworksError && !scope.accountResolving && !scope.storageV2Account && (
            <InlineError
              className="mb-4 px-5"
              message={t('portfolio.loadAddressesFailed')}
              retryLabel={t('common.retry')}
              retrying={scope.accountNetworksLoading}
              onRetry={() => void scope.refreshAccountNetworks()}
            />
          )}

          <ActionRow
            assetDomain={incognito.assetDomain}
            isShieldView={incognito.isShieldView}
            accountActionsReady={portfolio.accountActionsReady}
            canDepositWithdraw={scope.moveAndSwapActions.canDepositWithdraw}
            canSendPublic={scope.homeActions.canSendPublic}
            sendFromNativeShield={scope.homeActions.sendFromNativeShield}
            canReceivePublic={scope.homeActions.canReceivePublic}
            canShield={scope.homeActions.canShield}
            canUnshield={scope.homeActions.canUnshield}
            supportsSwap={scope.supportsSwap}
            canSwapPublic={scope.moveAndSwapActions.canSwapPublic}
            canSwapPrivate={scope.moveAndSwapActions.canSwapPrivate}
            canSwapShield={portfolio.canSwapShield}
            canSwapNativeZec={portfolio.canSwapNativeZec}
            shieldSendProviders={portfolio.shieldSendProviders}
            shieldReceiveProviders={portfolio.shieldReceiveProviders}
            onDeposit={() =>
              navigate.navigate('/transfer?intent=deposit&mode=private&from=public&to=private')
            }
            onWithdraw={() =>
              navigate.navigate('/transfer?intent=withdraw&mode=private&from=private&to=public')
            }
            onSend={actions.openSend}
            onReceive={actions.openReceive}
            onShield={() => navigate.navigate('/shield')}
            onUnshield={() => navigate.navigate('/unshield')}
            onSwap={actions.openSwap}
          />
          {scope.nearKeyUnsupported ? (
            <NearKeyUnsupportedHint
              className="mb-4 px-5"
              walletId={scope.effectiveWalletId}
              accountId={scope.effectiveAccountId}
              hasEd25519Key={scope.nearMessageKey?.ed25519KeyOnDevice === true}
            />
          ) : null}

          <HomeAdBanner />

          {/* Tabs */}
          <PortfolioTabs
            homeTabs={homeTabs}
            activeTab={route.activeTab}
            showProviders={portfolio.showProviders}
            showInlineSyncProgress={portfolio.showInlineSyncProgress}
            syncProgress={portfolio.syncProgress}
            currentHeight={portfolio.currentHeight}
            latestHeight={portfolio.latestHeight}
            etaMs={portfolio.etaMs}
            currentNetwork={scope.currentNetwork}
            storageV2Account={scope.storageV2Account}
            multichainPortfolio={portfolio.multichainPortfolio}
            portfolioLoadStatus={portfolio.portfolioLoadStatus}
            refreshPortfolio={portfolio.refreshPortfolio}
            assetPrices={portfolio.assetPrices}
            assetPriceStatus={portfolio.assetPriceStatus}
            balancesHidden={portfolio.balancesHidden}
            showShieldBalanceLoading={portfolio.showShieldBalanceLoading}
            effectiveAccount={scope.effectiveAccount}
            connectedDApps={dappMode.connectedDApps}
            showShieldIntro={portfolio.showShieldIntro}
            showNearConfidentialSetup={portfolio.showNearConfidentialSetup}
            quickShieldLabel={portfolio.quickShield.label}
            onContinueNearSetup={() =>
              void portfolio.shieldBalances.refreshBalances(true).catch(() => {})
            }
            onShieldNow={portfolio.quickShield.onOpen}
            assetDomain={incognito.assetDomain}
            effectiveWalletId={scope.effectiveWalletId}
            effectiveAccountId={scope.effectiveAccountId}
            onShieldForAsset={portfolio.quickShield.onShieldForAsset}
            canMigrateZcash={incognito.canMigrateZcash}
            onMoveZecToQuantumSafe={() =>
              navigate.navigate(migrationPath(incognito.migrationSource), {
                state: migrationEntryState(location)
              })
            }
            onSelectAsset={(assetId, fundingSource) => {
              const query = new URLSearchParams({
                assetId,
                domain: incognito.assetDomain,
                mode: incognito.walletMode
              })
              if (fundingSource) query.set('fundingSource', fundingSource)
              navigate.navigate(`/asset-detail?${query}`)
            }}
            onSelectConfidentialAsset={tokenId => {
              const assetId = resolveConfidentialDetailAssetId(
                portfolio.multichainPortfolio,
                tokenId
              )
              navigate.navigate(
                assetId
                  ? `/asset-detail?assetId=${encodeURIComponent(assetId)}&domain=shield&mode=${incognito.walletMode}`
                  : `/shield-provider?provider=near-confidential&assetId=${encodeURIComponent(tokenId)}`
              )
            }}
            onManageTokens={() => navigate.navigate('/manage-tokens')}
            showV1NetworkGuide={scope.showV1NetworkGuide}
            currentWalletId={scope.currentWalletId}
            currentAccountId={scope.currentAccountId}
            onAddV1Networks={() => {
              if (!currentWalletId || !currentAccountId) return
              navigate.navigate(
                `/account-networks?walletId=${encodeURIComponent(currentWalletId)}&accountId=${encodeURIComponent(currentAccountId)}&guide=v1`
              )
            }}
            activityFilterAssetId={route.activityFilterAssetId}
            activityFilterLabel={activityFilterLabel}
            onClearActivityFilter={() =>
              navigate.replace(clearHomeActivityAssetFilter(location.search))
            }
            accountCatalog={scope.accountCatalog}
            isShieldView={incognito.isShieldView}
            accountContextChanging={scope.accountContextChanging}
            modeScopeKey={scope.modeScopeKey}
            incognitoTransactionNetworks={incognito.incognito.transactionNetworks}
            focusTransactionId={route.focusTransactionId}
            onActivityClick={item => void actions.handleMultichainActivityClick(item)}
            onTabChange={value => {
              if (
                value === 'assets' ||
                value === 'dapp' ||
                value === 'providers' ||
                value === 'activity'
              ) {
                if (value !== 'activity') route.setFocusTransactionId(null)
                const path = homeTabPath(location.search, value)
                if (path === `${location.pathname}${location.search}`) return
                const scrollRegion = homeScrollRegion.current
                const tabs = homeTabs.current
                if (scrollRegion && tabs) {
                  const distanceToTabs =
                    tabs.getBoundingClientRect().top - scrollRegion.getBoundingClientRect().top
                  nextHomeScrollPosition.current =
                    scrollRegion.scrollTop + Math.min(0, distanceToTabs)
                }
                navigate.replace(path)
              }
            }}
          />
        </div>
      </div>

      <DappConnectionBars
        switching={Boolean(switchingTo)}
        connectedDApp={dappMode.connectedDApp}
        currentAccountAuthorized={dappMode.currentAccountAuthorized}
        canConnectCurrentAccount={dappMode.canConnectCurrentAccount}
        account={scope.effectiveAccount}
        accountName={scope.accountDisplayName}
        supportsDAppExecutionMode={dappMode.supportsDAppExecutionMode}
        executionMode={dappMode.dappExecutionMode.state?.mode}
        currentDAppUsesExecutionMode={dappMode.currentDAppUsesExecutionMode}
        darkPalette={darkDAppBar}
        modeControl={dappMode.dappModeControl}
        onManage={dappMode.handleDAppClick}
        onDisconnect={dappMode.disconnectDApp}
        onConnect={dappMode.connectCurrentAccount}
      />

      {actions.speedUpSheet}
      {portfolio.quickShield.dialog}
    </div>
  )
}
