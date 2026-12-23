import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { findAssetPrice } from '@/core/prices'
import { Tabs, TabsContent } from '../components/ui/tabs'
import { PageTabsList, PageTabsTrigger } from '../components/common/PageTabs'
import { DAppConnectPrompt } from '../components/dapp/DAppConnectPrompt'
import { ConnectedDAppBar } from '../components/dapp/ConnectedDAppBar'
import { HomeDAppList } from '../components/dapp/HomeDAppList'
import { AccountSwitcher } from '../components/account/AccountSwitcher'
import type { useAccountSwitch } from '../hooks/useAccountSwitch'
import { AccountTotalValue } from '../components/account/AccountTotalValue'
import { resolveAccountPortfolioValue } from '../services/account-list-model'
import { selectZcashUsdPrice } from '../hooks/useAssetPrices'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'
import { useIncognitoSetupResume } from '@/popup/hooks/useIncognitoSetupResume'
import {
  addIncognitoNetworkPath,
  incognitoPresentation
} from '@/popup/services/account-network-presentation'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/popup/services/account-networks-client'
import { HomeBalanceOverview } from '../components/portfolio/HomeBalanceOverview'
import { openModal } from '../provider/ModalManager'
import { useDAppConnection } from '../hooks/useDAppConnection'
import { useLocation, useNavigate } from '../provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { buildAccountKey, useAccountDataStore } from '@/store/account-data-store'
import { useZcashBalances } from '@/popup/hooks/usePortfolioSnapshot'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import {
  migrationAddresses,
  migrationEntryState,
  migrationPath
} from '@/popup/services/quantum-safe-migration'
import { getPortfolioSwitchPreview } from '@/store/balance'
import { getAccountDisplayName } from '@/lib/format'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { resolveShieldLoginKind } from '@/core/accounts/confidential-identity'
import { useSpeedUp } from '../hooks/useSpeedUp'
import { useHomeZcashTipProbe } from '../hooks/useHomeZcashTipProbe'
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover'
import { ExtensionUpdateBanner } from '../components/shell/ExtensionUpdateBanner'
import { SidebarModeToggle } from '../components/shell/SidebarModeToggle'
import { HomeAdBanner } from '../components/shell/HomeAdBanner'
import { TransportIntroSheet } from '../components/shell/TransportIntroSheet'
import { WalletActionButton } from '@/popup/components/portfolio/WalletActionButton'
import { WalletActionIcon } from '@/popup/components/portfolio/WalletActionIcon'
import { InlineError } from '@/popup/components/common/InlineError'
import { useHomeQuickShield } from '../components/portfolio/HomeQuickShield'
import { MultichainPortfolioPanel } from '../components/portfolio/MultichainPortfolioPanel'
import { Button } from '../components/ui/button'
import { HomeShieldProviders } from '../components/portfolio/ShieldProviderGrid'
import { resolveConfidentialDetailAssetId } from '@/core/portfolio/near-confidential-holdings'
import { MultichainActivityPanel } from '../components/transaction/MultichainActivityPanel'
import { EvmActivityRecovery } from '../components/evm/EvmActivityRecovery'
import { MultichainActivityDetail } from '../components/transaction/MultichainActivityDetail'
import type { ActivityItem } from '@/core/activity'
import { resolveEvmFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'
import {
  clearHomeActivityAssetFilter,
  clearHomeTransactionFocus,
  homeTabPath,
  homeAssetDomainPath,
  legacyShieldHomePath,
  resolveHomeAssetDomain,
  resolveHomeDefaultTab,
  type HomeAssetDomain
} from '../services/home-navigation'
import { summarizePortfolioFiat } from '@/core/portfolio/portfolio-fiat'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import { useActiveAccountNetworks } from '../hooks/useActiveAccountNetworks'
import { useWalletAssets } from '../hooks/useWalletAssets'
import { useShieldBalances } from '../hooks/useShieldBalances'
import { useHomeScrollPosition } from '../hooks/useHomeScrollPosition'
import { getAssetDomainRaw } from '../services/asset-domains'
import { useSettingsStore } from '@/store/settings-store'
import { ZcashSyncProgress } from '../components/zcash/ZcashSyncProgress'
import { useDAppExecutionMode } from '../hooks/useDAppExecutionMode'
import { DAppExecutionModeClientError } from '../services/dapp-execution-mode-client'
import { useDialog } from '../hooks/useDialog'
import { toast } from '@/store/toast-store'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import {
  resolveEffectiveAccountNetworks,
  resolveEffectiveActiveAccountIdentity
} from '../lib/effective-active-account'
import {
  getHomeAssetBreakdown,
  getHomePublicZecValues,
  resolveHomeCachedTotal,
  resolveHomeAssetDomainDisplay,
  resolveHomePortfolioTotalStatus
} from '../services/home-asset-breakdown'
import { buildShieldActionPath, selectHomeActions } from '../services/shield-action-selection'
import { canSwapNativeShieldZec } from '../services/shield-swap-zec-sources'
import { resolveHomeActionAvailability } from '../services/home-action-availability'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import { prewarmInitialSwapCatalog } from '../services/swap-catalog-loading'
import {
  createSwapTokenPreferenceScope,
  resolveSharedSwapPair
} from '../services/swap-token-selection'
import { useSwapPreferences } from '@/store/swap-store'
import {
  isAccountNetworkEnabled,
  isRetainedV1ZcashOnlyAccount
} from '@/core/wallet/account-network-selection'
import { defaultProvider } from '@/config/private-transport'
import { WALLET_CONFIG } from '@/config/wallet'
import { useTranslation } from '@/i18n'
import { taskWalletsEnabled, useTaskWallets } from '../hooks/useTaskWallets'
import {
  BNB_PRICE_ASSET_ID,
  summarizeTaskWallets,
  withTaskWalletsTotal
} from '../services/task-wallets-presentation'
import { TaskWalletsHomeRow } from '../components/portfolio/TaskWalletsHomeRow'
import { finishUnlockTiming } from '@/popup/services/unlock-timing'

const evmOperationsEnabled = resolveEvmFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
).newOperationsEnabled
const canUseSharedPortfolioTotalCache = __ENABLED_CHAIN_FEATURE_FLAGS__.length > 1

export function Home({
  switchingTo,
  onSwitchAccount,
  onSwitchSettled
}: ReturnType<typeof useAccountSwitch>) {
  useEffect(finishUnlockTiming, [])
  const { t } = useTranslation()
  const { confirm } = useDialog()
  const navigate = useNavigate()
  const location = useLocation()
  const {
    currentDApp,
    connectedDApps,
    currentAccountAuthorized,
    canConnectCurrentAccount,
    disconnectDApp,
    connectCurrentAccount
  } = useDAppConnection()
  const { requestSpeedUp, speedUpSheet } = useSpeedUp()
  const {
    getAccount,
    getWallet,
    currentNetwork,
    currentWalletId,
    currentAccountId,
    accountDisplayNames
  } = useWalletStore()
  const portfolioValues = useAccountDataStore(state => state.portfolioValues)
  const setPortfolioValueFor = useAccountDataStore(state => state.setPortfolioValueFor)
  const balances = useZcashBalances()
  const [focusTransactionId, setFocusTransactionId] = useState<string | null>(() =>
    new URLSearchParams(location.search).get('transactionId')
  )
  useEffect(() => {
    const shieldPath = legacyShieldHomePath(location.search)
    if (shieldPath) navigate.replace(shieldPath)
  }, [location.search, navigate])
  useEffect(() => {
    const transactionId = new URLSearchParams(location.search).get('transactionId')
    if (legacyShieldHomePath(location.search)) return
    if (transactionId) setFocusTransactionId(transactionId)
    const cleanPath = clearHomeTransactionFocus(location.search)
    if (cleanPath !== null) navigate.replace(cleanPath)
  }, [location.search, navigate])
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const setBalancesHidden = useSettingsStore(state => state.setBalancesHidden)
  const {
    activeAccount,
    catalog: accountCatalog,
    publicCatalog: publicAccountCatalog,
    loading: accountNetworksLoading,
    error: accountNetworksError,
    contextChanging,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks()

  useEffect(() => {
    if (switchingTo?.confirmed && !accountNetworksLoading && !contextChanging) onSwitchSettled()
  }, [switchingTo, accountNetworksLoading, contextChanging, onSwitchSettled])

  const accountContextChanging = contextChanging || Boolean(switchingTo)
  const effectiveAccount =
    switchingTo ??
    resolveEffectiveActiveAccountIdentity({
      currentWalletId,
      currentAccountId,
      nativeAccount: activeAccount
    })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const storageV2Account = switchingTo
    ? resolveEffectiveAccountNetworks(
        switchingTo.catalog?.accounts ?? [],
        switchingTo.walletId,
        switchingTo.accountId
      )
    : activeAccount
  const currentAccount = effectiveAccount
    ? getAccount(effectiveAccount.walletId, effectiveAccount.accountId)
    : null
  const currentWallet = effectiveWalletId ? getWallet(effectiveWalletId) : null
  const showV1NetworkGuide = isRetainedV1ZcashOnlyAccount(
    currentWallet,
    currentAccount,
    currentNetwork
  )
  const { isSyncing, syncProgress, currentHeight, latestHeight, etaMs, syncReason } =
    useAccountDataStore(state => state.getWalletSyncState(currentNetwork, effectiveWalletId ?? ''))
  const swapSelections = useSwapPreferences(state => state.tokenSelections)
  const swapEnabledChains = switchingTo
    ? undefined
    : storageV2Account?.networks.map(network => network.chain)
  const swapEnabledChainKey = swapEnabledChains?.map(chain => chain.id).join('|')
  useEffect(() => {
    if (
      !effectiveWalletId ||
      !effectiveAccountId ||
      !swapEnabledChains?.length ||
      !useSwapPreferences.persist.hasHydrated()
    )
      return
    const scope = createSwapTokenPreferenceScope(
      effectiveWalletId,
      effectiveAccountId,
      currentNetwork
    )
    const selection = resolveSharedSwapPair(
      scope ? swapSelections[scope] : undefined,
      swapEnabledChains
    )
    let active = true
    const warm = () => {
      if (active)
        void prewarmInitialSwapCatalog({
          enabledChains: swapEnabledChains,
          savedSourceAssetId: selection.tokenInId,
          savedDestinationAssetId: selection.tokenOutId
        })
    }
    const idleId = window.requestIdleCallback?.(warm, { timeout: 1500 })
    const timeoutId = idleId === undefined ? window.setTimeout(warm, 250) : undefined
    return () => {
      active = false
      if (idleId !== undefined) window.cancelIdleCallback(idleId)
      if (timeoutId !== undefined) window.clearTimeout(timeoutId)
    }
  }, [effectiveWalletId, effectiveAccountId, currentNetwork, swapEnabledChainKey, swapSelections])
  const activeTab = resolveHomeDefaultTab(location.search)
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
  const assetPriceStatus = !assetPrices
    ? 'loading'
    : assetPrices.status === 'error'
      ? 'error'
      : 'ready'
  const accountResolving = !storageV2Account && (accountNetworksLoading || accountContextChanging)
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
  const portfolioLoadStatus = portfolioLoading ? 'loading' : portfolioSnapshotStatus
  const incognito = getIncognito(storageV2Account, currentNetwork)
  const supportsDAppExecutionMode = incognito.networks.some(
    entry =>
      getNetworkExecutionCapabilities(storageV2Account, entry.chain.id, 'private', currentNetwork)
        .dapp
  )
  const dappExecutionMode = useDAppExecutionMode(
    Boolean(!switchingTo && supportsDAppExecutionMode && effectiveWalletId && effectiveAccountId),
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork
  )
  const connectedDApp = currentDApp && !('disconnectedBySite' in currentDApp) ? currentDApp : null
  const currentDAppUsesEvm = Boolean(
    connectedDApp?.evmAuthorization ||
    connectedDApp?.chainAuthorizations?.some(grant => grant.chainId.startsWith('eip155:'))
  )
  const currentDAppUsesNear = Boolean(
    connectedDApp?.chainAuthorizations?.some(
      grant => grant.chainId === 'near' || grant.chainId.startsWith('near:')
    )
  )
  const currentDAppUsesExecutionMode = currentDAppUsesEvm || currentDAppUsesNear
  const [pendingModeChange, setPendingModeChange] = useState<{
    scopeKey: string
    mode: DAppExecutionMode | null
  } | null>(null)
  const requestedMode = useRef<DAppExecutionMode | null>(null)
  const modeChangeRunning = useRef(false)
  const modeChangeRunId = useRef(0)
  const modeScopeKey = JSON.stringify([currentNetwork, effectiveWalletId, effectiveAccountId])
  const activeModeChange = pendingModeChange?.scopeKey === modeScopeKey ? pendingModeChange : null
  const modeSwitchPending = activeModeChange !== null
  const latestModeScopeKey = useRef(modeScopeKey)
  latestModeScopeKey.current = modeScopeKey
  useEffect(() => {
    modeChangeRunId.current += 1
    modeChangeRunning.current = false
    requestedMode.current = null
    setPendingModeChange(null)
    return () => {
      modeChangeRunId.current += 1
    }
  }, [modeScopeKey])
  const accountDisplayName =
    switchingTo?.name ??
    storageV2Account?.accountDisplayName ??
    (currentAccount && currentWalletId
      ? getAccountDisplayName(
          currentWalletId,
          currentAccount.id,
          currentAccount.name,
          accountDisplayNames
        )
      : 'Account 1')
  const supportsZcash =
    storageV2Account?.networks.some(network => network.chain.family === 'zcash') ??
    (currentAccount ? isAccountNetworkEnabled(currentAccount, currentNetwork, 'zcash') : false)
  useHomeZcashTipProbe(
    storageV2Account?.active &&
      supportsZcash &&
      effectiveWalletId &&
      effectiveAccountId &&
      !accountContextChanging
      ? modeScopeKey
      : null
  )
  const nearMessageKey = useNearMessageKeyFacts(storageV2Account)
  const nearKeyUnsupported =
    resolveShieldLoginKind(storageV2Account, nearMessageKey) === 'near-key-unsupported'
  const moveAndSwapActions = resolveHomeActionAvailability({
    account: storageV2Account ?? null,
    mainnet: currentNetwork === 'mainnet',
    evmOperationsEnabled,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    nearMessageKey
  })
  const supportsSwap =
    storageV2Account?.networks.some(network =>
      ['zcash', 'evm', 'bitcoin', 'near'].includes(network.chain.family)
    ) ??
    (Boolean(currentAccount) || accountNetworksLoading)
  const { interactionRequired, zcash } = getAccountExecutionCapabilities(
    storageV2Account?.walletSource,
    currentWallet?.keySource
  )
  const modeActionsReady =
    !accountContextChanging && (!supportsDAppExecutionMode || dappExecutionMode.ready)
  const modeSelectionDisabled = accountContextChanging || (!modeActionsReady && !modeSwitchPending)
  const privateDAppMode = supportsDAppExecutionMode && dappExecutionMode.state?.mode === 'private'
  const homeTabs = useRef<HTMLDivElement>(null)
  const enabledIncognito = useSettingsStore(state => state.incognitoCardScopes[modeScopeKey])
  const enableIncognitoCard = useSettingsStore(state => state.enableIncognitoCard)
  const { addFamily } = incognito
  const incognitoSetup = useIncognitoSetup(
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    incognito.canSetup && !accountContextChanging
  )
  const existingIncognito = !incognito.requiresBinding && incognitoSetup.status === 'complete'
  const presentation = incognitoPresentation(incognito, incognitoSetup.status, enabledIncognito)
  const resumeIncognitoSetup = useIncognitoSetupResume(true)
  const { region: homeScrollRegion, nextPosition: nextHomeScrollPosition } = useHomeScrollPosition(
    location.key,
    modeScopeKey
  )
  const incognitoEnabled =
    switchingTo && !storageV2Account
      ? Boolean(currentWallet && !interactionRequired && enabledIncognito)
      : (!contextChanging || Boolean(switchingTo)) && presentation.enabled
  const requestedAssetDomain = resolveHomeAssetDomain(location.search)
  const assetDomain =
    requestedAssetDomain === 'private' && !incognitoEnabled ? 'public' : requestedAssetDomain
  const walletMode = assetDomain === 'private' ? 'private' : 'public'
  const isShieldView = assetDomain === 'shield'
  const migrationSource = isShieldView ? 'shielded' : 'transparent'
  const currentZcashBalance =
    currentWalletId && currentAccountId
      ? balances.get(buildAccountKey(currentNetwork, currentWalletId, currentAccountId))
      : null
  const canMigrateZcash =
    assetDomain !== 'private' &&
    !accountContextChanging &&
    effectiveWalletId === currentWalletId &&
    effectiveAccountId === currentAccountId &&
    supportsZcash &&
    Boolean(migrationAddresses(currentNetwork, currentWallet, currentAccount, migrationSource)) &&
    Number(getFundingBalance(currentZcashBalance, migrationSource).available) > 0
  useEffect(() => {
    if (existingIncognito && effectiveWalletId && effectiveAccountId && !accountContextChanging) {
      enableIncognitoCard(modeScopeKey)
    }
  }, [
    existingIncognito,
    effectiveWalletId,
    effectiveAccountId,
    accountContextChanging,
    enableIncognitoCard,
    modeScopeKey
  ])
  const selectAssetDomain = (domain: HomeAssetDomain) => {
    if (domain === assetDomain) return
    setFocusTransactionId(null)
    navigate.replace(homeAssetDomainPath(location.search, domain))
  }
  const homeActions = selectHomeActions(storageV2Account, currentNetwork, nearMessageKey)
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
  const openSend = () => {
    const originPath = `${location.pathname}${location.search}`
    const useShield = isShieldView || homeActions.sendFromNativeShield
    const useNative =
      !isShieldView ||
      (shieldSendProviders.length === 1 && shieldSendProviders[0] === 'zcash-shield')
    const sendPath = useShield
      ? buildShieldActionPath('send', {
          account: effectiveAccount,
          provider: useNative ? 'zcash-shield' : undefined,
          originPath
        })
      : `/send?${new URLSearchParams({ mode: 'public', originPath })}`
    navigate.navigate(sendPath, {
      state: {
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        sendOriginHistory: {
          originPath,
          network: currentNetwork,
          walletId: effectiveWalletId,
          accountId: effectiveAccountId,
          entryKey: location.key
        }
      }
    })
  }
  const openSwap = () => {
    const account =
      effectiveWalletId && effectiveAccountId
        ? { walletId: effectiveWalletId, accountId: effectiveAccountId }
        : null
    if (isShieldView) {
      navigate.navigate(
        buildShieldActionPath('swap', {
          account,
          provider: !canSwapShield && canSwapNativeZec ? 'zcash-shield' : undefined
        })
      )
      return
    }
    const query = new URLSearchParams()
    if (effectiveWalletId && effectiveAccountId) {
      query.set('sourceWalletId', effectiveWalletId)
      query.set('sourceAccountId', effectiveAccountId)
    }
    query.set('balanceDomain', assetDomain)
    navigate.navigate(`/swap?${query.toString()}`)
  }
  const activityFilterAssetId = new URLSearchParams(location.search).get('assetId') || null
  const activityFilterAsset = activityFilterAssetId
    ? multichainPortfolio?.assets.find(asset => asset.asset.id === activityFilterAssetId)
    : undefined
  const activityFilterLabel = activityFilterAsset?.metadata.symbol ?? t('portfolio.asset')
  const previousActivityScope = useRef<string | null>(null)
  useEffect(() => {
    if (!effectiveWalletId || !effectiveAccountId) return
    const previousScope = previousActivityScope.current
    previousActivityScope.current = modeScopeKey
    if (previousScope && previousScope !== modeScopeKey && activityFilterAssetId) {
      navigate.replace(clearHomeActivityAssetFilter(location.search))
    }
  }, [
    activityFilterAssetId,
    effectiveWalletId,
    effectiveAccountId,
    modeScopeKey,
    location.search,
    navigate
  ])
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
    undefined,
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

  // Tasks open on the workbench; one it cannot show opens in the wallet.
  const openTaskWorkbench = (url: string | null) => {
    if (url === null) navigate.navigate('/task-wallets')
    else void chrome.tabs.create({ url })
  }

  const handleMultichainActivityClick = async (item: ActivityItem) => {
    setFocusTransactionId(null)
    await openModal({
      showCloseButton: true,
      body: (resolve: (value: unknown) => void, close: () => void) => (
        <MultichainActivityDetail
          item={item}
          network={network}
          portfolio={multichainPortfolio}
          accountNetworks={storageV2Account?.networks}
          perspective={{ viewedDomain: assetDomain }}
          onSpeedUp={requestSpeedUp}
          onClose={() => {
            close()
            resolve(undefined)
          }}
          onContinueSwap={transactionId =>
            navigate.navigate(`/swap?resumeApproval=${encodeURIComponent(transactionId)}`)
          }
        />
      )
    })
  }

  const handleDAppClick = async () => {
    if (!modeActionsReady || modeSwitchPending) return
    navigate.navigate(`/dapp-connections?mode=${privateDAppMode ? 'private' : 'public'}`)
  }

  const handleDAppExecutionModeChange = (mode: DAppExecutionMode) => {
    if (modeSelectionDisabled) return
    const current = dappExecutionMode.state
    if (!current) return
    if (mode === 'private' && !current.privateAvailable) {
      toast.error(t('portfolio.incognitoUnavailable'))
      return
    }
    requestedMode.current = mode
    if (modeChangeRunning.current) {
      setPendingModeChange({ scopeKey: modeScopeKey, mode })
      return
    }
    if (current.mode === mode) return
    modeChangeRunning.current = true
    const runId = ++modeChangeRunId.current
    setPendingModeChange({
      scopeKey: modeScopeKey,
      mode: mode === 'private' && !current.privateSetupCompleted ? null : mode
    })
    void (async () => {
      let committed = current
      while (requestedMode.current && requestedMode.current !== committed.mode) {
        const target = requestedMode.current
        const confirmPrivateSetup = target === 'private' && !committed.privateSetupCompleted
        if (confirmPrivateSetup) {
          const accepted = await confirm({
            title: t('portfolio.enableIncognitoAddress'),
            message: t('portfolio.connectedSitesAddress'),
            confirmText: t('common.enable')
          })
          if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
            return
          if (!accepted) break
          if (requestedMode.current !== target) continue
          setPendingModeChange({ scopeKey: modeScopeKey, mode: target })
        }
        let next
        let confirmAffectedOperations = false
        while (true) {
          try {
            next = await dappExecutionMode.setMode(target, {
              confirmPrivateSetup,
              confirmAffectedOperations
            })
            break
          } catch (error) {
            if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
              return
            if (requestedMode.current !== target) break
            if (
              !(error instanceof DAppExecutionModeClientError) ||
              error.code !== 'affected-operations-confirmation-required' ||
              confirmAffectedOperations ||
              !error.impact
            )
              throw error
            const count = error.impact.pendingApprovalCount
            const accepted = await confirm({
              title: t('portfolio.changeDappAddress'),
              message: t(count === 1 ? 'portfolio.cancelOneRequest' : 'portfolio.cancelRequests', {
                count
              }),
              confirmText: t('portfolio.changeAddress')
            })
            if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
              return
            if (!accepted || requestedMode.current !== target) break
            confirmAffectedOperations = true
          }
        }
        if (!next) {
          if (requestedMode.current !== target) continue
          break
        }
        if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey) return
        if (next.mode === committed.mode) {
          if (requestedMode.current === committed.mode) break
          throw new Error(t('portfolio.modeFailed'))
        }
        committed = next
      }
    })()
      .catch(error => {
        if (runId === modeChangeRunId.current && latestModeScopeKey.current === modeScopeKey) {
          toast.error(error instanceof Error ? error.message : t('portfolio.modeFailed'))
        }
      })
      .finally(() => {
        if (runId === modeChangeRunId.current && latestModeScopeKey.current === modeScopeKey) {
          requestedMode.current = null
          modeChangeRunning.current = false
          setPendingModeChange(null)
        }
      })
  }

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
  const dappModeControl = supportsDAppExecutionMode
    ? {
        busy: !modeActionsReady || dappExecutionMode.updating || modeSwitchPending,
        incognitoAvailable: dappExecutionMode.state?.privateAvailable === true,
        onChange: handleDAppExecutionModeChange
      }
    : undefined
  const darkDAppBar = assetDomain !== 'public'

  return (
    <div className="page-container min-h-0 overflow-hidden" data-home-domain={assetDomain}>
      {defaultProvider && <TransportIntroSheet eligible={Boolean(currentWallet)} />}
      <header className="home-wallet-header flex h-14 shrink-0 items-center justify-between gap-3 px-4">
        <AccountSwitcher
          key={modeScopeKey}
          switching={Boolean(switchingTo)}
          onSwitchAccount={onSwitchAccount}
          accountName={accountDisplayName}
          renderAccountTotal={account => (
            <AccountTotalValue
              snapshot={
                account.active && balanceDisplay.totals.all !== null
                  ? { totalUsd: balanceDisplay.totals.all, complete: !balanceDisplay.partial.all }
                  : resolveAccountPortfolioValue(
                      account.walletId,
                      account.accountId,
                      network,
                      portfolioValues,
                      balances,
                      selectZcashUsdPrice(assetPrices, network)
                    )
              }
              hidden={balancesHidden}
              className="max-w-[65%] shrink-0 truncate text-right text-sm font-semibold"
            />
          )}
          accountIdentity={effectiveAccount}
          accountCatalog={switchingTo ? null : accountCatalog}
          publicAccountCatalog={switchingTo?.catalog ?? publicAccountCatalog}
          accountCatalogError={accountNetworksError}
          defaultEvmMode={walletMode}
          className="min-w-0"
        />
        <div
          data-testid="home-header-actions"
          inert={Boolean(switchingTo)}
          className="flex items-center justify-end"
        >
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={t('portfolio.openMenu')}
                title={t('portfolio.menu')}
                className="wallet-interactive flex size-7 items-center justify-center rounded-md hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
              >
                <Icon icon="lucide:menu" width={21} height={21} />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" sideOffset={8} className="w-48 border-white/10 p-1">
              <SidebarModeToggle compact />
              {(
                [
                  ['accounts', 'lucide:wallet', '/account-list'],
                  ['dappConnections', 'lucide:plug', '/dapp-connections'],
                  ['settings', 'lucide:settings', '/settings']
                ] as const
              ).map(([label, icon, path]) => (
                <button
                  key={path}
                  type="button"
                  onClick={() =>
                    path === '/dapp-connections' ? void handleDAppClick() : navigate.navigate(path)
                  }
                  disabled={
                    path === '/dapp-connections' && (!modeActionsReady || modeSwitchPending)
                  }
                  className="wallet-interactive flex h-10 w-full items-center gap-3 rounded-md px-3 text-left text-sm hover:bg-white/5 active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Icon icon={icon} width={16} height={16} />
                  {t(`portfolio.${label}`)}
                </button>
              ))}
            </PopoverContent>
          </Popover>
        </div>
      </header>

      <div
        ref={homeScrollRegion}
        inert={Boolean(switchingTo)}
        data-testid="home-scroll-container"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-pt-10 [container-type:size]"
      >
        <div className="home-balance-header shrink-0 overflow-hidden rounded-b-[20px]">
          <HomeBalanceOverview
            key={modeScopeKey}
            domain={assetDomain}
            display={balanceDisplay}
            publicZecValues={getHomePublicZecValues(multichainPortfolio, assetPrices)}
            showIncognito={incognitoEnabled || incognito.canSetup || Boolean(addFamily)}
            hidden={balancesHidden}
            incognitoEnabled={incognitoEnabled}
            onAddIncognitoNetwork={
              addFamily && effectiveWalletId && effectiveAccountId
                ? () =>
                    navigate.navigate(
                      addIncognitoNetworkPath(effectiveWalletId, effectiveAccountId, addFamily)
                    )
                : undefined
            }
            onEnableIncognito={presentation.canStartSetup ? incognitoSetup.complete : undefined}
            autoOpenIncognitoSetup={resumeIncognitoSetup && presentation.canStartSetup}
            modeSelectionDisabled={
              accountContextChanging || !effectiveAccountId || !effectiveWalletId
            }
            quickShieldLabel={
              !shieldPortfolioEmpty && quickShield.eligible
                ? (quickShield.label ?? t('portfolio.assets'))
                : undefined
            }
            onQuickShield={quickShield.onOpen}
            shieldEmpty={shieldPortfolioEmpty}
            onExploreShieldProviders={() =>
              navigate.replace(homeTabPath(location.search, 'providers'))
            }
            onToggleHidden={() => setBalancesHidden(!balancesHidden)}
            onSelect={selectAssetDomain}
          />
        </div>

        {taskWalletsSummary && (
          <TaskWalletsHomeRow
            summary={taskWalletsSummary}
            hidden={balancesHidden}
            onOpen={openTaskWorkbench}
          />
        )}

        <ExtensionUpdateBanner />

        <div
          data-testid="home-mode-content"
          data-wallet-palette={assetDomain === 'public' ? 'public' : undefined}
          className="home-mode-content flex min-h-0 flex-1 flex-col bg-background pt-5 text-foreground"
        >
          {accountNetworksError && !accountResolving && !storageV2Account && (
            <InlineError
              className="mb-4 px-5"
              message={t('portfolio.loadAddressesFailed')}
              retryLabel={t('common.retry')}
              retrying={accountNetworksLoading}
              onRetry={() => void refreshAccountNetworks()}
            />
          )}

          <div
            data-testid="home-actions"
            data-wallet-action-domain={assetDomain}
            className={`wallet-action-row mb-6 grid auto-cols-fr grid-flow-col items-start gap-2 ${assetDomain === 'private' ? 'px-3' : 'px-2'}`}
          >
            {assetDomain === 'private' ? (
              <>
                <WalletActionButton
                  icon={<WalletActionIcon action="deposit" />}
                  label={t('portfolio.deposit')}
                  disabled={!accountActionsReady || !moveAndSwapActions.canDepositWithdraw}
                  onClick={() =>
                    navigate.navigate(
                      '/transfer?intent=deposit&mode=private&from=public&to=private'
                    )
                  }
                />
                <WalletActionButton
                  icon={<WalletActionIcon action="withdraw" />}
                  label={t('portfolio.withdraw')}
                  disabled={!accountActionsReady || !moveAndSwapActions.canDepositWithdraw}
                  onClick={() =>
                    navigate.navigate(
                      '/transfer?intent=withdraw&mode=private&from=private&to=public'
                    )
                  }
                />
              </>
            ) : (
              <>
                <WalletActionButton
                  icon={<WalletActionIcon action="send" shielded={isShieldView} />}
                  label={t('common.send')}
                  disabled={
                    !accountActionsReady ||
                    (isShieldView
                      ? shieldSendProviders.length === 0
                      : !homeActions.canSendPublic && !homeActions.sendFromNativeShield)
                  }
                  onClick={openSend}
                />
                <WalletActionButton
                  icon={<WalletActionIcon action="receive" shielded={isShieldView} />}
                  label={t('portfolio.receive')}
                  disabled={
                    !accountActionsReady ||
                    (isShieldView
                      ? shieldReceiveProviders.length === 0
                      : !homeActions.canReceivePublic)
                  }
                  onClick={() =>
                    navigate.navigate(
                      isShieldView
                        ? buildShieldActionPath('receive', {
                            account: effectiveAccount,
                            provider:
                              shieldReceiveProviders.length === 1 &&
                              shieldReceiveProviders[0] === 'zcash-shield'
                                ? 'zcash-shield'
                                : undefined
                          })
                        : '/receive'
                    )
                  }
                />
              </>
            )}
            {assetDomain !== 'private' && (
              <WalletActionButton
                icon={<WalletActionIcon action="shield" />}
                label={t('portfolio.shield')}
                disabled={!accountActionsReady || !homeActions.canShield}
                onClick={() => navigate.navigate('/shield')}
              />
            )}
            {isShieldView && (
              <WalletActionButton
                icon={<WalletActionIcon action="unshield" />}
                label={t('portfolio.unshield')}
                disabled={!accountActionsReady || !homeActions.canUnshield}
                onClick={() => navigate.navigate('/unshield')}
              />
            )}
            <WalletActionButton
              icon={<WalletActionIcon action="swap" />}
              label={t('portfolio.swap')}
              disabled={
                !supportsSwap ||
                !accountActionsReady ||
                (assetDomain === 'public' && !moveAndSwapActions.canSwapPublic) ||
                (assetDomain === 'private' && !moveAndSwapActions.canSwapPrivate) ||
                (isShieldView && !canSwapShield && !canSwapNativeZec)
              }
              onClick={openSwap}
            />
          </div>
          {nearKeyUnsupported ? (
            <NearKeyUnsupportedHint
              className="mb-4 px-5"
              walletId={effectiveWalletId}
              accountId={effectiveAccountId}
              hasEd25519Key={nearMessageKey?.ed25519KeyOnDevice === true}
            />
          ) : null}

          <HomeAdBanner />

          {/* Tabs */}
          <Tabs
            ref={homeTabs}
            value={activeTab}
            onValueChange={value => {
              if (
                value === 'assets' ||
                value === 'dapp' ||
                value === 'providers' ||
                value === 'activity'
              ) {
                if (value !== 'activity') setFocusTransactionId(null)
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
              <TabsContent
                value="assets"
                className="mt-0 flex flex-col data-[state=inactive]:hidden"
              >
                {showShieldIntro ? (
                  <section className="mx-4 mt-12 rounded-lg bg-wallet-surface px-4 py-6 text-center">
                    <p className="text-base font-medium">
                      {showNearConfidentialSetup
                        ? t('portfolio.setupNear')
                        : quickShield.label
                          ? t('portfolio.availableToShield', { amount: quickShield.label })
                          : t('portfolio.assetsToShield')}
                    </p>
                    <p className="mt-1 text-sm text-wallet-secondary">
                      {showNearConfidentialSetup
                        ? t('portfolio.confirmOnDevice')
                        : t('portfolio.moveToShield')}
                    </p>
                    <Button
                      size="wallet"
                      className="mt-4 h-10 gap-1 px-7"
                      aria-haspopup={showNearConfidentialSetup ? undefined : 'dialog'}
                      onClick={event => {
                        if (showNearConfidentialSetup)
                          void shieldBalances.refreshBalances(true).catch(() => {})
                        else quickShield.onOpen(event.currentTarget)
                      }}
                    >
                      {t(showNearConfidentialSetup ? 'common.continue' : 'portfolio.shieldNow')}
                      <Icon icon="lucide:arrow-right" width={14} aria-hidden="true" />
                    </Button>
                  </section>
                ) : !multichainPortfolio && portfolioLoadStatus === 'error' ? (
                  <InlineError
                    className="mx-5 my-3"
                    message={t('portfolio.loadPortfolioFailed')}
                    retryLabel={t('common.retry')}
                    onRetry={() => void refreshPortfolio(true)}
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
                    onShieldForAsset={quickShield.onShieldForAsset}
                    onMoveZecToQuantumSafe={
                      canMigrateZcash
                        ? () =>
                            navigate.navigate(migrationPath(migrationSource), {
                              state: migrationEntryState(location)
                            })
                        : undefined
                    }
                    onRefresh={refreshPortfolio}
                    onSelectAsset={(assetId, fundingSource) => {
                      const query = new URLSearchParams({
                        assetId,
                        domain: assetDomain,
                        mode: walletMode
                      })
                      if (fundingSource) query.set('fundingSource', fundingSource)
                      navigate.navigate(`/asset-detail?${query}`)
                    }}
                    onSelectConfidentialAsset={tokenId => {
                      const assetId = resolveConfidentialDetailAssetId(multichainPortfolio, tokenId)
                      navigate.navigate(
                        assetId
                          ? `/asset-detail?assetId=${encodeURIComponent(assetId)}&domain=shield&mode=${walletMode}`
                          : `/shield-provider?provider=near-confidential&assetId=${encodeURIComponent(tokenId)}`
                      )
                    }}
                    onManageTokens={() => navigate.navigate('/manage-tokens')}
                  />
                )}
                {showV1NetworkGuide && currentWalletId && currentAccountId && (
                  <div className="mt-auto pt-5">
                    <button
                      type="button"
                      onClick={() =>
                        navigate.navigate(
                          `/account-networks?walletId=${encodeURIComponent(currentWalletId)}&accountId=${encodeURIComponent(currentAccountId)}&guide=v1`
                        )
                      }
                      className="wallet-interactive mx-4 mb-6 flex min-h-[73px] w-[calc(100%-2rem)] flex-col justify-center rounded-lg border border-border bg-wallet-surface px-3 text-left hover:bg-accent active:bg-wallet-selected focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="text-base font-medium">{t('portfolio.addNetworks')}</span>
                        <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary">
                          {t('portfolio.addNow')}{' '}
                          <Icon icon="lucide:chevron-right" width={14} height={14} />
                        </span>
                      </span>
                      <span className="mt-1 text-xs text-muted">{t('portfolio.moreNetworks')}</span>
                    </button>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="activity" className="mt-0">
                {activityFilterAssetId && (
                  <div className="flex min-h-10 items-center justify-between gap-2 border-b border-border px-5 py-2">
                    <span className="min-w-0 truncate text-sm text-wallet-secondary">
                      {activityFilterLabel}
                    </span>
                    <button
                      type="button"
                      aria-label={t('activity.clearAsset')}
                      title={t('activity.clearFilter')}
                      onClick={() =>
                        navigate.replace(clearHomeActivityAssetFilter(location.search))
                      }
                      className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <Icon icon="lucide:x" width={15} height={15} />
                    </button>
                  </div>
                )}
                <MultichainActivityPanel
                  walletId={effectiveWalletId}
                  accountId={effectiveAccountId}
                  network={network}
                  portfolio={multichainPortfolio}
                  accountNetworks={storageV2Account?.networks}
                  accountCatalog={accountCatalog}
                  accountMode={assetDomain === 'private' ? 'private' : 'main'}
                  allExecutionModes={assetDomain === 'shield'}
                  filterAssetId={activityFilterAssetId ?? undefined}
                  filterDomain={assetDomain}
                  showToolbar={!activityFilterAssetId}
                  showStatusFilter={isShieldView}
                  toolbarAction={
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
                        executionMode={assetDomain === 'private' ? 'private' : 'main'}
                        accountNetworks={
                          assetDomain === 'private'
                            ? incognito.transactionNetworks
                            : storageV2Account.networks
                        }
                        onItemClick={handleMultichainActivityClick}
                      />
                    )
                  }
                  focusTransactionId={focusTransactionId}
                  onItemClick={handleMultichainActivityClick}
                />
              </TabsContent>
            </div>
          </Tabs>
        </div>
      </div>

      {!switchingTo && connectedDApp && currentAccountAuthorized && (
        <ConnectedDAppBar
          dapp={connectedDApp}
          account={effectiveAccount}
          executionMode={
            supportsDAppExecutionMode ? (dappExecutionMode.state?.mode ?? null) : 'main'
          }
          darkPalette={darkDAppBar}
          modeControl={dappModeControl}
          onManage={handleDAppClick}
          onDisconnect={disconnectDApp}
        />
      )}
      {!switchingTo && connectedDApp && !currentAccountAuthorized && canConnectCurrentAccount && (
        <DAppConnectPrompt
          host={connectedDApp.host}
          favicon={connectedDApp.favicon}
          accountName={accountDisplayName}
          executionMode={
            !currentDAppUsesExecutionMode || !supportsDAppExecutionMode
              ? 'main'
              : (dappExecutionMode.state?.mode ?? null)
          }
          darkPalette={darkDAppBar}
          modeControl={currentDAppUsesExecutionMode ? dappModeControl : undefined}
          onConnect={() => connectCurrentAccount(connectedDApp.origin)}
        />
      )}

      {speedUpSheet}
      {quickShield.dialog}
    </div>
  )
}
