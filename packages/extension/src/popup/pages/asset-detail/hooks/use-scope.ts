import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { resolveEvmFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'
import { resolveShieldLoginKind } from '@/core/accounts/confidential-identity'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import {
  resolveNearConfidentialZecDetail,
  resolveNearConfidentialZecHolding
} from '@/core/portfolio/near-confidential-holdings'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import type { PortfolioChainView } from '@/core/portfolio'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import {
  useBonsaiAddress,
  usePortfolioSnapshot,
  useZcashBalance
} from '@/popup/hooks/usePortfolioSnapshot'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { useSwapTokenCatalog } from '@/popup/hooks/useSwapTokenCatalog'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'
import { getIncognito } from '@/services/account/account-networks-client'
import { incognitoPresentation } from '@/services/account/account-network-presentation'
import { getNativeZcashDetailFallback } from '@/services/portfolio/asset-detail-balance'
import { resolveHomeActionAvailability } from '@/popup/pages/home/utils/home-action-availability'
import {
  getShieldTransferChainIds,
  isNearIncognitoCatalogAsset
} from '@/services/confidential/shield-transfer'
import { canAuthorizeNearConfidentialShield } from '@/services/confidential/shield-login'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { readAssetDetailRoute } from '../route'
import { parseRequestedAsset, resolveInitialDomain } from '../utils/route'

export function useScope() {
  const location = useLocation()
  const sendOriginPath = `${location.pathname}${location.search}`
  const [searchParams] = useSearchParams()
  const route = readAssetDetailRoute(searchParams)
  const requestedAssetId = route.assetId
  const requestedAsset = useMemo(() => parseRequestedAsset(requestedAssetId), [requestedAssetId])
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const nearCatalogTokens = useSwapTokenCatalog(
    currentNetwork === 'mainnet' && requestedAsset?.chainId === 'near:mainnet'
  )
  const {
    activeAccount: storageV2Account,
    loading: accountNetworksLoading,
    contextChanging: accountContextChanging,
    error: accountNetworksError,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks()
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: storageV2Account
  })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const bonsaiAddress = useBonsaiAddress(effectiveWalletId, effectiveAccountId)
  const modeScopeKey = JSON.stringify([currentNetwork, effectiveWalletId, effectiveAccountId])
  const detailScopeKey = JSON.stringify([modeScopeKey, requestedAssetId])
  const sendOriginHistory = effectiveAccount
    ? {
        originPath: sendOriginPath,
        network: currentNetwork,
        walletId: effectiveAccount.walletId,
        accountId: effectiveAccount.accountId,
        entryKey: location.key
      }
    : undefined
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const [assetRefresh, setAssetRefresh] = useState<{ key: string; success: boolean } | null>(null)
  const [assetRetry, setAssetRetry] = useState<{ scope: string; attempt: number } | null>(null)
  const retryAttempt = assetRetry?.scope === detailScopeKey ? assetRetry.attempt : 0
  const {
    model,
    status,
    initialChainBalancesPending,
    scopeKey: portfolioScopeKey,
    refresh,
    prices
  } = useWalletAssets(effectiveWalletId, effectiveAccountId, {
    detailAssetId: requestedAsset?.id,
    focusedChainId: requestedAsset?.chainId
  })
  const cachedZcashBalance = useZcashBalance(currentNetwork, effectiveWalletId, effectiveAccountId)
  const priceStatus: 'loading' | 'error' | 'ready' = !prices
    ? 'loading'
    : prices.status === 'error'
      ? 'error'
      : 'ready'
  const load = useCallback((forceRefresh = false) => refresh(forceRefresh), [refresh])

  const visibleModel = isPortfolioModelForScope(model, effectiveWalletId, effectiveAccountId)
    ? model
    : null
  const requestedChainId = requestedAsset?.chainId ?? null
  const requestedAccountNetwork =
    requestedChainId !== null &&
    storageV2Account?.walletId === effectiveWalletId &&
    storageV2Account.accountId === effectiveAccountId &&
    storageV2Account.networks.find(network => network.chain.id === requestedChainId)
  const requestedChainEnabled = Boolean(requestedAccountNetwork)
  const nativeAsset = visibleModel?.assets.find(item => item.asset.id === requestedAssetId)
  const zcashFallback = useMemo(
    () =>
      !nativeAsset && requestedAccountNetwork && requestedAssetId
        ? getNativeZcashDetailFallback(currentNetwork, requestedAssetId, cachedZcashBalance)
        : null,
    [nativeAsset, requestedAccountNetwork, requestedAssetId, currentNetwork, cachedZcashBalance]
  )
  const waitingForNativeZcash = Boolean(zcashFallback && !cachedZcashBalance)
  const confidentialOnlyDetail = useMemo(
    () =>
      nativeAsset || zcashFallback || !requestedAssetId
        ? null
        : resolveNearConfidentialZecDetail({
            model: visibleModel,
            network: currentNetwork,
            walletId: effectiveWalletId,
            accountId: effectiveAccountId,
            assetId: requestedAssetId
          }),
    [
      nativeAsset,
      zcashFallback,
      visibleModel,
      currentNetwork,
      effectiveWalletId,
      effectiveAccountId,
      requestedAssetId
    ]
  )
  const asset = nativeAsset ?? zcashFallback ?? confidentialOnlyDetail?.asset ?? null
  const chain: PortfolioChainView | null =
    confidentialOnlyDetail?.chain ??
    visibleModel?.chains.find(item => item.chain.id === asset?.asset.chainId) ??
    (zcashFallback && requestedAccountNetwork
      ? {
          chain: requestedAccountNetwork.chain,
          status: 'loading',
          assets: [],
          errorCodes: []
        }
      : null)
  const assetRefreshKey =
    (!asset || zcashFallback) &&
    visibleModel &&
    requestedChainEnabled &&
    portfolioScopeKey &&
    !accountContextChanging
      ? JSON.stringify([portfolioScopeKey, requestedAssetId, retryAttempt])
      : null
  useEffect(() => {
    if (!assetRefreshKey || !requestedChainId) return
    let active = true
    void refresh(retryAttempt > 0, { chainIds: [requestedChainId] }).then(success => {
      if (active) setAssetRefresh({ key: assetRefreshKey, success })
    })
    return () => {
      active = false
    }
  }, [assetRefreshKey, retryAttempt, requestedChainId, refresh])

  const { interactionRequired, zcash } = getAccountExecutionCapabilities(
    storageV2Account?.walletSource,
    currentWallet?.keySource
  )
  const incognito = getIncognito(storageV2Account, currentNetwork)
  const privateNetwork = incognito.networks.find(entry => entry.chain.id === chain?.chain.id)
  const privateTransferEligible = incognito.transferNetworks.some(
    entry => entry.chain.id === chain?.chain.id
  )
  const evmOperationsEnabled = resolveEvmFeatureRuntimePolicy(
    __ENABLED_CHAIN_FEATURE_FLAGS__
  ).newOperationsEnabled
  const nearMessageKey = useNearMessageKeyFacts(storageV2Account)
  const shieldLogin = resolveShieldLoginKind(storageV2Account, nearMessageKey)
  const nearKeyUnsupported = shieldLogin === 'near-key-unsupported'
  const moveAndSwapActions = resolveHomeActionAvailability({
    account: storageV2Account ?? null,
    mainnet: currentNetwork === 'mainnet',
    evmOperationsEnabled,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    nearMessageKey
  })
  const shieldChainIds = getShieldTransferChainIds(storageV2Account, currentNetwork === 'mainnet')
  // Chain membership only. NEAR shield login opens near-confidential actions below.
  const evmShieldEligible = Boolean(chain && shieldChainIds.includes(chain.chain.id))
  const nearConfidentialAuthorized = canAuthorizeNearConfidentialShield(
    storageV2Account,
    currentNetwork === 'mainnet',
    nearMessageKey
  )
  const hasConfidentialCapability = shieldChainIds.length > 0
  const canUseNearConfidential = hasConfidentialCapability || nearConfidentialAuthorized
  const refreshConfidentialBalances =
    evmShieldEligible ||
    (chain?.chain.family === 'zcash' && shieldChainIds.length > 0) ||
    (nearConfidentialAuthorized &&
      (Boolean(confidentialOnlyDetail) ||
        chain?.chain.family === 'near' ||
        chain?.chain.family === 'zcash'))
  const { confidential } = usePortfolioSnapshot(effectiveWalletId, effectiveAccountId, {
    enabled: refreshConfidentialBalances,
    autoRefresh: false,
    confidentialAuthorize: false
  })
  const loadingConfidentialBalance =
    refreshConfidentialBalances &&
    Boolean(portfolioScopeKey) &&
    visibleModel?.confidential?.status !== 'ready' &&
    (!confidential.attempted || confidential.connecting)
  const nearConfidentialZec = asset
    ? resolveNearConfidentialZecHolding({
        model: visibleModel,
        network: currentNetwork,
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        assetId: asset.asset.id
      })
    : null
  const enabledIncognito = useSettingsStore(state => state.incognitoCardScopes[modeScopeKey])
  const { status: incognitoStatus } = useIncognitoSetup(
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    !accountContextChanging && incognito.canSetup
  )
  const showIncognito =
    !accountContextChanging &&
    Boolean(privateNetwork) &&
    incognitoPresentation(incognito, incognitoStatus, enabledIncognito).enabled
  const initialDomain = resolveInitialDomain(route)
  const canMovePrivate =
    privateTransferEligible ||
    Boolean(
      privateNetwork &&
      moveAndSwapActions.canDepositWithdrawNear &&
      asset &&
      nearCatalogTokens &&
      isNearIncognitoCatalogAsset(asset, [], nearCatalogTokens, currentNetwork)
    )

  const accountLoading = accountContextChanging || (!storageV2Account && accountNetworksLoading)
  const assetRefreshing = assetRefreshKey !== null && assetRefresh?.key !== assetRefreshKey
  const assetRefreshFailed =
    assetRefreshKey !== null && assetRefresh?.key === assetRefreshKey && !assetRefresh.success
  const awaitingAsset =
    accountLoading ||
    assetRefreshing ||
    status === 'loading' ||
    (status !== 'error' && initialChainBalancesPending && !visibleModel)
  const kind =
    (!asset || !chain || waitingForNativeZcash) && requestedChainId && awaitingAsset
      ? 'loading'
      : !requestedAssetId || !asset || !chain || (waitingForNativeZcash && assetRefreshFailed)
        ? 'unavailable'
        : 'ready'
  const refreshFailed =
    Boolean(requestedChainId) && (status === 'error' || assetRefreshFailed || accountNetworksError)

  const retry = () => {
    if (accountNetworksError) void refreshAccountNetworks()
    if (assetRefreshFailed) setAssetRetry({ scope: detailScopeKey, attempt: retryAttempt + 1 })
    else if (status === 'error') void load(true)
  }

  return {
    kind,
    refreshFailed,
    retry,
    location,
    searchParams,
    sendOriginPath,
    route,
    requestedAssetId,
    requestedAsset,
    currentWalletId,
    currentAccountId,
    currentWallet,
    currentNetwork,
    storageV2Account,
    accountContextChanging,
    effectiveAccount,
    effectiveWalletId,
    effectiveAccountId,
    bonsaiAddress,
    modeScopeKey,
    detailScopeKey,
    sendOriginHistory,
    chainEndpointRuntimeKey,
    model,
    prices,
    priceStatus,
    cachedZcashBalance,
    visibleModel,
    requestedAccountNetwork,
    requestedChainEnabled,
    zcashFallback,
    waitingForNativeZcash,
    confidentialOnlyDetail,
    asset,
    chain,
    interactionRequired,
    zcash,
    incognito,
    privateNetwork,
    privateTransferEligible,
    nearMessageKey,
    shieldLogin,
    nearKeyUnsupported,
    moveAndSwapActions,
    evmShieldEligible,
    nearConfidentialAuthorized,
    hasConfidentialCapability,
    canUseNearConfidential,
    loadingConfidentialBalance,
    nearConfidentialZec,
    showIncognito,
    initialDomain,
    canMovePrivate
  }
}

export type AssetDetailScope = ReturnType<typeof useScope>
export type ReadyAssetDetailScope = AssetDetailScope & {
  readonly kind: 'ready'
  readonly asset: NonNullable<AssetDetailScope['asset']>
  readonly chain: NonNullable<AssetDetailScope['chain']>
}
