import { useCallback, useEffect, useMemo } from 'react'
import { findAssetPrice } from '@/core/prices'
import { summarizePortfolioFiat } from '@/core/portfolio/portfolio-fiat'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import { useTranslation } from '@/i18n'
import { useWalletStore } from '@/store/wallet-store'
import { useAccountDataStore } from '@/store/account-data-store'
import { getPortfolioSwitchPreview } from '@/store/balance'
import { useSettingsStore } from '@/store/settings-store'
import { WALLET_CONFIG } from '@/config/wallet'
import { useHomeQuickShield } from '../../../components/portfolio/HomeQuickShield'
import type { useAccountSwitch } from '../../../hooks/useAccountSwitch'
import { useShieldBalances } from '../../../hooks/useShieldBalances'
import { useWalletAssets } from '../../../hooks/useWalletAssets'
import { taskWalletsEnabled, useTaskWallets } from '../../../hooks/useTaskWallets'
import { getAssetDomainRaw } from '@/services/portfolio/asset-domains'
import {
  getHomeAssetBreakdown,
  resolveHomeCachedTotal,
  resolveHomeAssetDomainDisplay,
  resolveHomePortfolioTotalStatus
} from '@/services/portfolio/home-asset-breakdown'
import type { HomeAssetDomain, HomeDefaultTab } from '../utils/home-navigation'
import { canSwapNativeShieldZec } from '@/services/confidential/shield-swap-zec-sources'
import {
  BNB_PRICE_ASSET_ID,
  summarizeTaskWallets,
  withTaskWalletsTotal
} from '@/services/task/task-wallets-presentation'
import type { useScope } from './use-scope'

const canUseSharedPortfolioTotalCache = __ENABLED_CHAIN_FEATURE_FLAGS__.length > 1

export function usePortfolio({
  scope,
  switchingTo,
  activeTab,
  isShieldView,
  assetDomain,
  walletMode
}: {
  readonly scope: ReturnType<typeof useScope>
  readonly switchingTo: ReturnType<typeof useAccountSwitch>['switchingTo']
  readonly activeTab: HomeDefaultTab
  readonly isShieldView: boolean
  readonly assetDomain: HomeAssetDomain
  readonly walletMode: 'private' | 'public'
}) {
  const { t } = useTranslation()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const portfolioValues = useAccountDataStore(state => state.portfolioValues)
  const setPortfolioValueFor = useAccountDataStore(state => state.setPortfolioValueFor)
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const setBalancesHidden = useSettingsStore(state => state.setBalancesHidden)
  const {
    effectiveWalletId,
    effectiveAccountId,
    storageV2Account,
    accountContextChanging,
    accountResolving,
    homeActions,
    interactionRequired,
    zcash,
    supportsZcash,
    modeScopeKey
  } = scope

  const { isSyncing, syncProgress, currentHeight, latestHeight, etaMs, syncReason } =
    useAccountDataStore(state => state.getWalletSyncState(currentNetwork, effectiveWalletId ?? ''))
  const walletAssets = useWalletAssets(effectiveWalletId, effectiveAccountId, {
    enabled: !switchingTo,
    priceDemand: activeTab === 'assets' ? { kind: 'assets' } : undefined
  })
  const { refresh: refreshWalletAssets, prices: assetPrices } = walletAssets
  const {
    model: portfolioSnapshot,
    status: portfolioSnapshotStatus,
    settled: portfolioSettled,
    initialChainBalancesPending
  } = switchingTo
    ? getPortfolioSwitchPreview(switchingTo.walletId, switchingTo.accountId)
    : walletAssets
  const refreshPortfolio = useCallback(
    async (forceDiscovery = false) => {
      await refreshWalletAssets(forceDiscovery, { forceDiscovery })
    },
    [refreshWalletAssets]
  )
  const assetPriceStatus: 'loading' | 'ready' | 'error' = !assetPrices
    ? 'loading'
    : assetPrices.status === 'error'
      ? 'error'
      : 'ready'
  const scopedPortfolio = isPortfolioModelForScope(
    portfolioSnapshot,
    effectiveWalletId,
    effectiveAccountId
  )
    ? portfolioSnapshot
    : null
  const hasCachedBalances =
    scopedPortfolio?.chains.some(chain => chain.status === 'ready' || chain.assets.length > 0) ||
    scopedPortfolio?.confidential?.status === 'ready' ||
    Boolean(scopedPortfolio?.confidential?.assets.length)
  const portfolioLoading = !hasCachedBalances && (accountResolving || initialChainBalancesPending)
  const multichainPortfolio = portfolioLoading ? null : scopedPortfolio
  const portfolioLoadStatus: 'loading' | 'ready' | 'error' = portfolioLoading
    ? 'loading'
    : portfolioSnapshotStatus

  const shieldBalanceScope =
    !accountContextChanging &&
    effectiveWalletId &&
    effectiveAccountId &&
    storageV2Account?.walletId === effectiveWalletId &&
    storageV2Account.accountId === effectiveAccountId
      ? { network: currentNetwork, keyDomainId: effectiveWalletId, accountId: effectiveAccountId }
      : null
  const shieldBalances = useShieldBalances({
    active: isShieldView && shieldBalanceScope !== null,
    enabled: homeActions.canManageNear,
    scope: shieldBalanceScope,
    hardware: interactionRequired,
    authorizationPath: '/shield-provider?provider=near-confidential'
  })
  const showShieldBalanceLoading = shieldBalances.balances === null && shieldBalances.loading
  const showNearConfidentialSetup =
    interactionRequired &&
    shieldBalances.balances === null &&
    !shieldBalances.loading &&
    shieldBalances.errorCode === 'authorization_required'
  const accountActionsReady = shieldBalanceScope !== null
  const canSwapShield = homeActions.providersFor('swap').length > 0
  const nativeZecSwapContext = {
    account: storageV2Account,
    network: currentNetwork,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    keySource: zcash.keySource
  }
  const canSwapNativeZec = canSwapNativeShieldZec(nativeZecSwapContext)
  const shieldSendProviders = homeActions.providersFor('send')
  const shieldReceiveProviders = homeActions.providersFor('receive')

  const network = currentNetwork
  const multichainFiat = useMemo(
    () => summarizePortfolioFiat(multichainPortfolio, assetPrices),
    [multichainPortfolio, assetPrices]
  )
  const multichainTotalUsd = multichainFiat.totalUsd
  const portfolioTotalStatus = resolveHomePortfolioTotalStatus(
    multichainPortfolio,
    portfolioLoadStatus,
    assetPriceStatus,
    effectiveWalletId,
    effectiveAccountId,
    multichainFiat
  )
  const assetBreakdown = getHomeAssetBreakdown({
    livePortfolioTotal: portfolioTotalStatus === 'ready' || portfolioTotalStatus === 'partial',
    portfolio: multichainPortfolio,
    prices: assetPrices
  })

  useEffect(() => {
    if (
      !canUseSharedPortfolioTotalCache ||
      switchingTo ||
      !effectiveWalletId ||
      !effectiveAccountId ||
      !multichainPortfolio ||
      multichainPortfolio.scope.keyDomainId !== effectiveWalletId ||
      multichainPortfolio.scope.accountId !== effectiveAccountId ||
      multichainPortfolio.status === 'loading' ||
      multichainPortfolio.status === 'error' ||
      !assetPrices ||
      assetPriceStatus === 'loading'
    ) {
      return
    }

    setPortfolioValueFor(network, effectiveWalletId, effectiveAccountId, {
      valuationBasis: 'wallet-assets-v2',
      totalUsd: multichainTotalUsd,
      updatedAt: Date.now(),
      complete:
        multichainPortfolio.status === 'ready' &&
        assetPriceStatus === 'ready' &&
        multichainFiat.missingAssetCount === 0 &&
        multichainFiat.staleAssetCount === 0
    })
  }, [
    assetPriceStatus,
    assetPrices,
    effectiveAccountId,
    effectiveWalletId,
    multichainFiat.missingAssetCount,
    multichainFiat.staleAssetCount,
    multichainPortfolio,
    multichainTotalUsd,
    network,
    switchingTo,
    setPortfolioValueFor
  ])

  const taskWallets = useTaskWallets({
    enabled: taskWalletsEnabled && Boolean(effectiveWalletId && effectiveAccountId),
    pollMs: 20_000,
    scopeKey: modeScopeKey
  })
  // Task addresses on BSC hold BNB; the overview only prices SOL.
  const taskWalletsSummary = summarizeTaskWallets(
    taskWallets.overview,
    {
      bnbUsd: findAssetPrice(assetPrices, BNB_PRICE_ASSET_ID)?.priceUsd ?? null
    },
    t
  )
  const portfolioDisplay = resolveHomeAssetDomainDisplay({
    portfolio: multichainPortfolio,
    walletId: effectiveWalletId,
    accountId: effectiveAccountId,
    loadStatus: portfolioLoadStatus,
    settled: portfolioSettled,
    priceStatus: assetPriceStatus,
    totalStatus: portfolioTotalStatus,
    fiat: multichainFiat,
    breakdown: assetBreakdown,
    cachedTotalUsd: canUseSharedPortfolioTotalCache
      ? resolveHomeCachedTotal(
          portfolioValues,
          network,
          effectiveWalletId,
          effectiveAccountId,
          undefined
        )
      : null
  })
  const balanceDisplay = withTaskWalletsTotal(portfolioDisplay, taskWalletsSummary)

  const syncIncomplete =
    syncProgress < 100 &&
    (syncProgress > 0 ||
      latestHeight - currentHeight > WALLET_CONFIG.SYNC.SILENT_SYNC_THRESHOLD_BLOCKS)
  const showInlineSyncProgress =
    supportsZcash &&
    walletMode === 'public' &&
    (isSyncing || (syncReason !== 'wallet_state_error' && syncIncomplete))
  const quickShield = useHomeQuickShield({
    active: !accountContextChanging,
    activeAccount: storageV2Account,
    walletId: effectiveWalletId,
    accountId: effectiveAccountId,
    domain: assetDomain,
    model: multichainPortfolio,
    prices: assetPrices,
    balancesHidden
  })
  const shieldPortfolioEmpty =
    !accountContextChanging &&
    !initialChainBalancesPending &&
    portfolioSettled &&
    !balanceDisplay.loading.shield &&
    multichainPortfolio !== null &&
    multichainPortfolio.assets.every(asset => getAssetDomainRaw(asset, 'shield') === '0') &&
    !multichainPortfolio.confidential?.assets.some(asset => BigInt(asset.availableRaw) > 0n)
  const showShieldIntro =
    isShieldView &&
    shieldPortfolioEmpty &&
    (showNearConfidentialSetup ||
      (quickShield.eligible && !showShieldBalanceLoading && !shieldBalances.errorCode))
  const showProviders = isShieldView

  return {
    portfolioValues,
    balancesHidden,
    setBalancesHidden,
    assetPrices,
    assetPriceStatus,
    refreshPortfolio,
    portfolioSettled,
    initialChainBalancesPending,
    multichainPortfolio,
    portfolioLoadStatus,
    shieldBalances,
    showShieldBalanceLoading,
    showNearConfidentialSetup,
    accountActionsReady,
    canSwapShield,
    canSwapNativeZec,
    shieldSendProviders,
    shieldReceiveProviders,
    network,
    balanceDisplay,
    taskWalletsSummary,
    syncProgress,
    currentHeight,
    latestHeight,
    etaMs,
    showInlineSyncProgress,
    quickShield,
    shieldPortfolioEmpty,
    showShieldIntro,
    showProviders
  }
}
