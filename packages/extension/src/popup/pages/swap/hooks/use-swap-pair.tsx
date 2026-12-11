import type { SwapSessionBindings } from '../types'
import { publishSwapPageFields, readSwapPageState } from '../swap-page-store'
import { useMemo, useRef, useEffect } from 'react'
import { resolveSharedSwapPair, isSameSwapAsset } from '@/popup/pages/swap/model/token-selection'
import {
  hasNativeZecConfidentialSwapRoute,
  parseShieldSwapZecSourceParam,
  type ShieldSwapZecSourceKind
} from '@/popup/pages/shield/model/swap-zec-sources'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import { useSwapPreferences } from '@/store/swap-store'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapState } from '../../../hooks/useSwapState'
import { NEAR_MAINNET_CHAIN_ID } from '@/core/chains/near/near-portfolio-assets'
import { ZcashSyncProgress } from '../../../components/zcash/ZcashSyncProgress'

export function useSwapPair(__input: SwapSessionBindings) {
  const {
    storageV2Account,
    savedTokenSelection,
    enabledSwapChains,
    useSharedSwapPair,
    swapPreferencesHydrated,
    swapAccountScope,
    shieldSwapSelected,
    swapPreferenceScope,
    nativeZecShieldAvailable,
    searchParams,
    accountNetworksReady,
    shieldSourceInitialized,
    setShieldZecSource,
    privateExecutionSupported,
    nativeZecConfidentialAvailable,
    requestedSourceAssetId,
    crossChainWithdrawRoute,
    privateFundingDestinationAsset,
    crossChainSendScopeMatches,
    requestedDestinationAssetId,
    privateFundingDestinationChain,
    selectionSwapChains,
    accountNetworksError,
    sourceMode,
    cachedAssetPrices,
    syncState,
    syncReadStatus
  } = __input
  const {
    crossChainSendRequested,
    currentNetwork,
    effectiveAccountId,
    effectiveWalletId,
    isPrivateFunding,
    lockedAssetFlowRequested,
    ordinarySwapRequested,
    privateTransferRequested,
    publicPrivacySendRequested,
    shieldNativeZecSwap,
    walletSourcesScope
  } = readSwapPageState()
  const sharedSwapPair = useMemo(
    () => resolveSharedSwapPair(savedTokenSelection, enabledSwapChains),
    [savedTokenSelection, enabledSwapChains]
  )
  const displaySharedPair = useMemo(() => {
    if (!useSharedSwapPair || !swapPreferencesHydrated || !swapAccountScope) return undefined
    if (
      !shieldSwapSelected &&
      sharedSwapPair.tokenInId &&
      isSameSwapAsset(sharedSwapPair.tokenInId, sharedSwapPair.tokenOutId)
    )
      return { ...sharedSwapPair, tokenOutId: null, tokenOutSymbol: undefined }
    return sharedSwapPair
  }, [
    useSharedSwapPair,
    swapPreferencesHydrated,
    swapAccountScope,
    shieldSwapSelected,
    sharedSwapPair
  ])
  const activeSharedPair = swapPreferenceScope ? displaySharedPair : undefined
  const defaultShieldZecSource: ShieldSwapZecSourceKind =
    nativeZecShieldAvailable &&
    hasNativeZecConfidentialSwapRoute(
      storageV2Account,
      currentNetwork,
      __ENABLED_CHAIN_FEATURE_FLAGS__
    ) &&
    isSameSwapAsset(ZEC_ZCASH_ASSET, sharedSwapPair.tokenInId) &&
    searchParams.get('provider') !== 'near-confidential' &&
    !searchParams.has('assetId') &&
    !searchParams.has('source')
      ? 'native-shielded'
      : 'intents'
  const shieldSourceAccountScope = accountNetworksReady
    ? `${currentNetwork}:${effectiveWalletId}:${effectiveAccountId}`
    : null
  const previousShieldSourceAccountScope = useRef<string | null>(null)
  useEffect(() => {
    if (!accountNetworksReady || !shieldSourceAccountScope) return
    const routeSource = parseShieldSwapZecSourceParam(searchParams.get('shieldZecSource'))
    const accountChanged =
      previousShieldSourceAccountScope.current !== null &&
      previousShieldSourceAccountScope.current !== shieldSourceAccountScope
    if (routeSource) {
      shieldSourceInitialized.current = true
      setShieldZecSource(routeSource)
    } else if (accountChanged) {
      shieldSourceInitialized.current = false
      setShieldZecSource('intents')
    }
    previousShieldSourceAccountScope.current = shieldSourceAccountScope
  }, [accountNetworksReady, shieldSourceAccountScope, searchParams, setShieldZecSource])
  useEffect(() => {
    if (
      shieldSwapSelected &&
      !shieldSourceInitialized.current &&
      accountNetworksReady &&
      swapPreferencesHydrated &&
      swapPreferenceScope
    ) {
      shieldSourceInitialized.current = true
      setShieldZecSource(defaultShieldZecSource)
    }
  }, [
    shieldSwapSelected,
    accountNetworksReady,
    swapPreferencesHydrated,
    swapPreferenceScope,
    defaultShieldZecSource
  ])
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const defaultSwapChainId =
    storageV2Account?.walletSource.kind === 'private-key'
      ? (storageV2Account.networks.find(
          network =>
            network.chain.id === useSettingsStore.getState().chainEndpointSettings.activeEvmChainId
        )?.chain.id ?? storageV2Account.networks[0]?.chain.id)
      : undefined
  const privateSwapChainId = privateExecutionSupported
    ? (storageV2Account?.networks.find(
        network => network.chain.id === 'eip155:1' && network.privateExecutionAddress
      )?.chain.id ??
      storageV2Account?.networks.find(
        network => network.chain.family === 'evm' && network.privateExecutionAddress
      )?.chain.id)
    : undefined
  const swap = useSwapState(
    lockedAssetFlowRequested ||
      crossChainSendRequested ||
      !ordinarySwapRequested ||
      !swapPreferencesHydrated
      ? null
      : swapPreferenceScope,
    {
      catalogScope: walletSourcesScope,
      allowSameZecAssetPair: shieldNativeZecSwap && nativeZecConfidentialAvailable,
      sourceAssetId: requestedSourceAssetId,
      destinationAssetId:
        crossChainWithdrawRoute?.destinationAssetId ??
        privateFundingDestinationAsset ??
        (crossChainSendScopeMatches ? requestedDestinationAssetId : null),
      destinationApiChainId:
        crossChainWithdrawRoute?.destinationApiChainId ?? privateFundingDestinationChain,
      enabledChains: selectionSwapChains,
      enabledChainsError: accountNetworksError,
      savedSourceAssetId: activeSharedPair?.tokenInId,
      savedDestinationAssetId: activeSharedPair?.tokenOutId,
      defaultSourceChainId:
        isPrivateFunding && privateFundingDestinationChain
          ? privateFundingDestinationChain === 'near'
            ? NEAR_MAINNET_CHAIN_ID
            : `eip155:${privateFundingDestinationChain}`
          : shieldNativeZecSwap
            ? storageV2Account?.networks.find(network => network.chain.family === 'zcash')?.chain.id
            : !crossChainSendRequested &&
                !privateTransferRequested &&
                !isPrivateFunding &&
                !publicPrivacySendRequested &&
                sourceMode === 'private' &&
                !activeSharedPair
              ? privateSwapChainId
              : defaultSwapChainId
    },
    currentNetwork,
    cachedAssetPrices
  )
  const sharedSourceMatches =
    !activeSharedPair?.tokenInId ||
    Boolean(swap.tokenIn && isSameSwapAsset(swap.tokenIn.assetId, activeSharedPair.tokenInId))
  const sharedDestinationMatches =
    !activeSharedPair?.tokenOutId ||
    Boolean(swap.tokenOut && isSameSwapAsset(swap.tokenOut.assetId, activeSharedPair.tokenOutId))
  const sharedPairMatches = sharedSourceMatches && sharedDestinationMatches
  const feeSyncScope = syncState?.isSyncing ? 'syncing' : 'idle'
  const zcashSyncActionStatus =
    swap.isZecSource && syncState?.isSyncing && syncReadStatus === 'available' ? (
      <ZcashSyncProgress className="mb-2 w-fit" showLabel {...syncState} />
    ) : null

  publishSwapPageFields({ swap }, ['swap'])

  return {
    displaySharedPair,
    activeSharedPair,
    defaultShieldZecSource,
    quoteMode,
    sharedSourceMatches,
    sharedDestinationMatches,
    sharedPairMatches,
    feeSyncScope,
    zcashSyncActionStatus
  }
}
