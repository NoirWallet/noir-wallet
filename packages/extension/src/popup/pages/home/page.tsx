import { useEffect, useSyncExternalStore } from 'react'
import { supportsZcashBirthdayBackup } from '@/core/wallet/account-network-selection'
import { ZcashBirthdayBackupNotice } from '@/popup/components/zcash/ZcashBirthdayBackupNotice'
import { useTranslation } from '@/i18n'
import { defaultProvider } from '@/config/private-transport'
import { isNymRecommended, subscribeRpcRegistry } from '@/infrastructure/chains/rpc-endpoints'
import { HomeBalanceOverview } from '../../components/portfolio/HomeBalanceOverview'
import { TaskWalletsHomeRow } from '../../components/portfolio/TaskWalletsHomeRow'
import { InlineError } from '../../components/common/InlineError'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import { ExtensionUpdateBanner } from '../../components/shell/ExtensionUpdateBanner'
import { HomeAdBanner } from '../../components/shell/HomeAdBanner'
import { TransportIntroSheet } from '../../components/shell/TransportIntroSheet'
import { useHomeScrollPosition } from '../../hooks/useHomeScrollPosition'
import type { useAccountSwitch } from '../../hooks/useAccountSwitch'
import { addIncognitoNetworkPath } from '@/services/account/account-network-presentation'
import { getHomePublicZecValues } from '@/services/portfolio/home-asset-breakdown'
import { homeTabPath } from './utils/home-navigation'
import { finishUnlockTiming } from '@/services/wallet/unlock-timing'
import { ActionRow } from './components/action-row'
import { DappConnectionBars } from './components/dapp-connection-bars'
import { Header } from './components/header'
import { PortfolioTabs } from './components/portfolio-tabs'
import { useActions } from './hooks/use-actions'
import { useDappMode } from './hooks/use-dapp-mode'
import { useIncognito } from './hooks/use-incognito'
import { usePortfolio } from './hooks/use-portfolio'
import { useRouteSync } from './hooks/use-route-sync'
import { useScope } from './hooks/use-scope'
import { useSwapPrewarm } from './hooks/use-swap-prewarm'

export function Home({
  switchingTo,
  onSwitchAccount,
  onSwitchSettled
}: ReturnType<typeof useAccountSwitch>) {
  useEffect(finishUnlockTiming, [])
  const scope = useScope({ switchingTo, onSwitchSettled })
  const recommendNym = useSyncExternalStore(subscribeRpcRegistry, isNymRecommended)
  const route = useRouteSync(scope)
  const incognito = useIncognito(scope, switchingTo, route)
  const portfolio = usePortfolio({ scope, switchingTo, activeTab: route.activeTab, incognito })
  const dappMode = useDappMode({ scope, switchingTo })
  const actions = useActions({ scope, route, incognito, portfolio })
  useSwapPrewarm({ switchingTo, ...scope })
  const { t } = useTranslation()
  const { navigate, location } = route
  const scroll = useHomeScrollPosition(location.key, scope.modeScopeKey)
  const { effectiveWalletId, effectiveAccountId } = scope
  const { addFamily } = incognito
  const { assets, quickShield } = portfolio

  return (
    <div
      className="page-container min-h-0 overflow-hidden"
      data-home-domain={incognito.assetDomain}
    >
      {defaultProvider?.id === 'nym' && recommendNym && scope.currentWallet && (
        <TransportIntroSheet />
      )}
      <ExtensionUpdateBanner inert={Boolean(switchingTo)} />
      <Header
        switchingTo={switchingTo}
        onSwitchAccount={onSwitchAccount}
        scope={scope}
        incognito={incognito}
        portfolio={portfolio}
        dappMode={dappMode}
      />

      <div
        ref={scroll.region}
        data-testid="home-scroll-container"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-pt-10 [container-type:size]"
      >
        <div
          inert={scope.accountContextChanging}
          className="home-balance-header shrink-0 overflow-hidden rounded-b-[20px]"
        >
          <HomeBalanceOverview
            key={scope.modeScopeKey}
            domain={incognito.assetDomain}
            display={portfolio.balanceDisplay}
            publicZecValues={getHomePublicZecValues(assets.model, assets.prices)}
            showIncognito={
              incognito.incognitoEnabled ||
              incognito.incognito.canSetup ||
              Boolean(incognito.addFamily)
            }
            hidden={assets.balancesHidden}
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
              !portfolio.shieldPortfolioEmpty && quickShield.eligible
                ? (quickShield.label ?? t('portfolio.assets'))
                : undefined
            }
            onQuickShield={quickShield.onOpen}
            shieldEmpty={portfolio.shieldPortfolioEmpty}
            onExploreShieldProviders={() =>
              navigate.replace(homeTabPath(location.search, 'providers'))
            }
            onToggleHidden={() => portfolio.setBalancesHidden(!assets.balancesHidden)}
            onSelect={incognito.selectAssetDomain}
          />
        </div>

        {!scope.accountContextChanging && portfolio.taskWalletsSummary && (
          <TaskWalletsHomeRow
            summary={portfolio.taskWalletsSummary}
            hidden={assets.balancesHidden}
            onOpen={actions.openTaskWorkbench}
          />
        )}

        <div
          data-testid="home-mode-content"
          data-wallet-palette={incognito.assetDomain === 'public' ? 'public' : undefined}
          className="home-mode-content flex min-h-0 flex-1 flex-col bg-background pt-5 text-foreground"
        >
          {!scope.accountContextChanging &&
            scope.storageV2Account?.active &&
            supportsZcashBirthdayBackup(scope.storageV2Account) && (
              <ZcashBirthdayBackupNotice
                key={scope.modeScopeKey}
                walletId={scope.storageV2Account.walletId}
                accountId={scope.storageV2Account.accountId}
              />
            )}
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
            scope={scope}
            availability={portfolio.availability}
            actions={actions.wallet}
          />
          {!scope.accountContextChanging && scope.nearKeyUnsupported ? (
            <NearKeyUnsupportedHint
              className="mb-4 px-5"
              walletId={scope.effectiveWalletId}
              accountId={scope.effectiveAccountId}
              hasEd25519Key={scope.nearMessageKey?.ed25519KeyOnDevice === true}
            />
          ) : null}

          <HomeAdBanner walletId={effectiveWalletId} accountId={effectiveAccountId} />

          <PortfolioTabs
            scroll={scroll}
            route={route}
            scope={scope}
            activityAccountCatalog={switchingTo?.catalog ?? scope.accountCatalog}
            incognito={incognito}
            portfolio={portfolio}
            connectedDApps={dappMode.connectedDApps}
            assetActions={actions.assets}
            onActivityClick={actions.handleMultichainActivityClick}
          />
        </div>
      </div>

      <DappConnectionBars
        switching={Boolean(switchingTo)}
        dappMode={dappMode}
        account={scope.effectiveAccount}
        accountName={scope.accountDisplayName}
        darkPalette={incognito.assetDomain !== 'public'}
      />

      {actions.speedUpSheet}
      {quickShield.dialog}
    </div>
  )
}
