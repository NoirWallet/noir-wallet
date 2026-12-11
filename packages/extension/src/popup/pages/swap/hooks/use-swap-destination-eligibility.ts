import type { SwapSessionBindings } from '../types'
import { readSwapPageState } from '../swap-page-store'
import { useCallback, useMemo, useEffect } from 'react'
import {
  resolveSwapRecipientChainId,
  filterSwapDestinationTokens,
  isIncognitoSwapDestinationToken,
  isConfidentialSwapDestinationSupported,
  isIncognitoSwapDestinationChain,
  swapTokenBalanceKey
} from '@/popup/pages/swap/model/page-model'
import { isZecToken } from '../utils/helper'
import { useRestoreSwapPair } from '@/popup/hooks/useRestoreSwapPair'
import { safeBig } from '@/lib/big'
import {
  isSameSwapTokenRouteIdentity,
  isSwapAssetOnEnabledChain
} from '@/popup/pages/swap/model/catalog-loading'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { isCrossChainSendDestination } from '@/popup/services/cross-chain-send-assets'
import {
  resolveSwapTokenSelection,
  shouldWaitForSwapDestination
} from '@/popup/pages/swap/model/token-selection'
import type { RheaSwapToken } from '@/services/swap/providers/rhea'

export function useSwapDestinationEligibility(__input: SwapSessionBindings) {
  const {
    enabledSwapChains,
    privateDestinationSelectionRequested,
    hasManagedZcashDestination,
    privateSwapRequested,
    supportsPrivateDestination,
    privateSwapSourceTokens,
    privateWalletSwapSourceTokens,
    walletSwapSourceTokens,
    privateSwapDestinationCatalogs,
    restoreSavedSwapPair,
    swapPreferencesHydrated,
    swapPreferenceScope,
    activeSharedPair,
    selectionSwapChains,
    isSelectablePrivateSource,
    walletSourcesLoading,
    privateFundingDestinationChain,
    privateFundingDestinationAsset,
    requestedSourceAssetId,
    privateFundingAmount,
    initializedPrivateFundingScope,
    walletSwapSourceBalances,
    lockedSourceToken,
    privateFundingDestinationToken,
    preferredSwapSourceAssetId,
    privateTransferDestinationToken,
    requestedSourceToken,
    nearBalanceWithdrawRequested,
    crossChainWithdrawRoute,
    privateTransferRecipient,
    privateTransferAmount,
    initializedPrivateTransferScope,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipient,
    setZecRecipientSelection,
    setUseCustomRecipient,
    crossChainDraftScope,
    initializedCrossChainSendScope,
    setHydratedCrossChainSendScope,
    requestedCrossChainDestinationToken,
    selectedSendDestination,
    sendDestinationCatalog,
    sendDestinationCatalogKey,
    sendDestinationCatalogRevision,
    requestedCrossChainRecipient,
    requestedCrossChainAmount,
    CROSS_CHAIN_SEND_CAPABILITIES,
    requestedDestinationAssetId,
    initializedDestinationScope,
    requestedDestinationToken,
    savedTokenSelection,
    crossChainSendScopeMatches,
    sourceMode
  } = __input
  const page = readSwapPageState()
  // The page snapshot is an untyped bag so hooks can publish during render.
  // This field is published by useSwapPair before this hook reads it.
  const swap = page.swap as SwapSessionBindings['swap']
  const {
    crossChainSendRequested,
    currentNetwork,
    effectiveAccountId,
    effectiveWalletId,
    isPrivateFunding,
    lockedAssetFlowRequested,
    ordinarySwapRequested,
    portfolio,
    privateTransferRequested,
    publicPrivacySendRequested,
    shieldNativeZecSwap,
    walletSourcesScope
  } = page
  const isDestinationNetworkEnabled = useCallback(
    (token: RheaSwapToken) =>
      !ordinarySwapRequested ||
      shieldNativeZecSwap ||
      Boolean(
        enabledSwapChains?.some(
          chain => chain.id === resolveSwapRecipientChainId(token, currentNetwork)
        )
      ),
    [ordinarySwapRequested, shieldNativeZecSwap, enabledSwapChains, currentNetwork]
  )
  const availableDestinationTokens = useMemo(
    () =>
      filterSwapDestinationTokens(
        swap.destinationTokens,
        privateDestinationSelectionRequested ? 'basic' : undefined
      ).filter(isDestinationNetworkEnabled),
    [swap.destinationTokens, privateDestinationSelectionRequested, isDestinationNetworkEnabled]
  )
  const isDestinationEligible = useCallback(
    (token: RheaSwapToken, source: RheaSwapToken | null) =>
      (!ordinarySwapRequested ||
        shieldNativeZecSwap ||
        !isZecToken(token) ||
        (hasManagedZcashDestination && !isZecToken(source))) &&
      (!privateDestinationSelectionRequested ||
        (privateSwapRequested
          ? isIncognitoSwapDestinationToken(token)
          : isConfidentialSwapDestinationSupported(token))) &&
      (!privateSwapRequested ||
        (isIncognitoSwapDestinationChain(token, source) &&
          (supportsPrivateDestination(token, 'main') ||
            supportsPrivateDestination(token, 'private')))),
    [
      ordinarySwapRequested,
      shieldNativeZecSwap,
      hasManagedZcashDestination,
      privateDestinationSelectionRequested,
      privateSwapRequested,
      supportsPrivateDestination
    ]
  )
  const pairSourceTokens = privateSwapRequested ? privateSwapSourceTokens : swap.sourceTokens
  const pairWalletSources = privateSwapRequested
    ? privateWalletSwapSourceTokens
    : walletSwapSourceTokens
  const pairSameChainDestinations = privateSwapRequested
    ? privateSwapDestinationCatalogs.sameChain
    : availableDestinationTokens
  const pairCrossChainDestinations = privateSwapRequested
    ? privateSwapDestinationCatalogs.crossChain
    : availableDestinationTokens
  useRestoreSwapPair({
    enabled: restoreSavedSwapPair && swapPreferencesHydrated && Boolean(swapPreferenceScope),
    scope: { network: currentNetwork, walletId: effectiveWalletId, accountId: effectiveAccountId },
    savedSelection: activeSharedPair,
    portfolio,
    enabledChains: selectionSwapChains,
    sourceTokens: pairSourceTokens,
    walletSourceTokens: pairWalletSources,
    sameChainDestinations: pairSameChainDestinations,
    crossChainDestinations: pairCrossChainDestinations,
    privateSwap: privateSwapRequested,
    isSelectablePrivateSource,
    isDestinationNetworkEnabled,
    isDestinationEligible,
    swap
  })

  useEffect(() => {
    if (
      restoreSavedSwapPair ||
      (shieldNativeZecSwap && swap.isZecSource) ||
      !swapPreferencesHydrated ||
      !swapPreferenceScope ||
      !swap.selectionReady ||
      (lockedAssetFlowRequested && swap.areTokensLoading) ||
      (walletSourcesLoading && !ordinarySwapRequested) ||
      (walletSwapSourceTokens.length === 0 &&
        !ordinarySwapRequested &&
        (!swap.selectedSourceAssetId || lockedAssetFlowRequested))
    ) {
      return
    }
    if (isPrivateFunding) {
      const walletSourceIds = new Set(walletSwapSourceTokens.map(token => token.assetId))
      const initializationScope = [
        walletSourcesScope,
        privateFundingDestinationChain,
        privateFundingDestinationAsset,
        requestedSourceAssetId,
        privateFundingAmount
      ].join(':')
      const needsInitialization = initializedPrivateFundingScope.current !== initializationScope
      const currentSource = swap.sourceTokens.find(
        token => token.assetId === swap.tokenIn?.assetId && walletSourceIds.has(token.assetId)
      )
      const positiveBalanceSource = walletSwapSourceTokens.find(token => {
        const balance = walletSwapSourceBalances.get(swapTokenBalanceKey(token))
        return balance !== undefined && safeBig(balance).gt(0)
      })
      const sourceToken = requestedSourceAssetId
        ? lockedSourceToken
        : ((needsInitialization
            ? swap.sourceTokens.find(
                token =>
                  token.assetId === privateFundingDestinationToken?.assetId &&
                  walletSourceIds.has(token.assetId)
              )
            : currentSource) ??
          currentSource ??
          positiveBalanceSource ??
          swap.sourceTokens.find(token => token.assetId === preferredSwapSourceAssetId) ??
          swap.sourceTokens.find(token => walletSourceIds.has(token.assetId)))
      initializedPrivateFundingScope.current = initializationScope
      if (sourceToken && !isSameSwapTokenRouteIdentity(sourceToken, swap.tokenIn)) {
        swap.selectTokenIn(sourceToken, false)
      } else if (requestedSourceAssetId && !sourceToken && swap.tokenIn) {
        swap.clearTokenPairForFlow()
      }
      if (needsInitialization && privateFundingAmount) {
        swap.updateAmountIn(privateFundingAmount)
      }
      if (
        privateFundingDestinationToken &&
        !isSameSwapTokenRouteIdentity(swap.tokenOut, privateFundingDestinationToken)
      ) {
        swap.selectTokenOutForFlow(privateFundingDestinationToken)
      } else if (
        !privateFundingDestinationToken &&
        (needsInitialization || !swap.destinationTokensLoading) &&
        swap.tokenOut
      ) {
        swap.clearTokenOutForFlow()
      }
      return
    }
    if (privateTransferRequested) {
      const sourceToken = lockedSourceToken
      const destinationToken = privateTransferDestinationToken
      const initializationScope = [
        walletSourcesScope,
        requestedSourceToken?.assetId,
        requestedSourceToken?.isNative,
        nearBalanceWithdrawRequested ? privateFundingDestinationAsset : null,
        nearBalanceWithdrawRequested ? privateTransferDestinationToken?.isNative : null,
        crossChainWithdrawRoute?.destinationAssetId,
        crossChainWithdrawRoute?.recipient,
        privateTransferRecipient,
        privateTransferAmount
      ].join(':')
      if (sourceToken && destinationToken) {
        const pairMatchesRequest = nearBalanceWithdrawRequested
          ? isSameSwapTokenRouteIdentity(swap.tokenIn, sourceToken) &&
            isSameSwapTokenRouteIdentity(swap.tokenOut, destinationToken)
          : swap.tokenIn?.assetId === sourceToken.assetId &&
            swap.tokenIn.blockchain === sourceToken.blockchain &&
            swap.tokenOut?.assetId === destinationToken.assetId &&
            swap.tokenOut.blockchain === destinationToken.blockchain
        if (!pairMatchesRequest) swap.setTokenPair(sourceToken, destinationToken)
      } else if (!swap.areTokensLoading && swap.tokenIn) {
        swap.clearTokenPairForFlow()
      }
      if (
        initializedPrivateTransferScope.current !== initializationScope &&
        sourceToken &&
        destinationToken
      ) {
        if (publicPrivacySendRequested && isZecToken(destinationToken)) {
          if (!publicPrivacySendRouteReady || !walletSourcesScope || !publicPrivacySendRecipient) {
            return
          }
          setZecRecipientSelection({
            scope: walletSourcesScope,
            address: publicPrivacySendRecipient
          })
        }
        initializedPrivateTransferScope.current = initializationScope
        swap.setRecipientAddress(
          crossChainWithdrawRoute?.recipient ??
            publicPrivacySendRecipient ??
            privateTransferRecipient
        )
        swap.updateAmountIn(privateTransferAmount)
        setUseCustomRecipient(true)
      }
      return
    }
    if (crossChainSendRequested) {
      const sourceToken = lockedSourceToken ?? requestedSourceToken
      if (!sourceToken) {
        if (!swap.areTokensLoading && !walletSourcesLoading) {
          if (swap.tokenIn) {
            swap.clearTokenPairForFlow()
            return
          }
          if (
            crossChainDraftScope &&
            initializedCrossChainSendScope.current !== crossChainDraftScope
          ) {
            initializedCrossChainSendScope.current = crossChainDraftScope
            setHydratedCrossChainSendScope(crossChainDraftScope)
          }
        }
        return
      }
      if (
        swap.tokenIn?.assetId !== sourceToken.assetId ||
        swap.tokenIn.rheaChainId !== sourceToken.rheaChainId
      ) {
        swap.setTokenPair(sourceToken, null)
        return
      }
      if (crossChainDraftScope && initializedCrossChainSendScope.current !== crossChainDraftScope) {
        if (
          requestedCrossChainDestinationToken &&
          (swap.tokenOut?.assetId !== requestedCrossChainDestinationToken.assetId ||
            swap.tokenOut.rheaChainId !== requestedCrossChainDestinationToken.rheaChainId)
        ) {
          swap.selectTokenOutForFlow(requestedCrossChainDestinationToken)
          return
        }
        if (!requestedCrossChainDestinationToken && swap.tokenOut) {
          swap.clearTokenOutForFlow()
          return
        }
        if (
          !requestedCrossChainDestinationToken &&
          (swap.destinationTokensLoading ||
            (selectedSendDestination &&
              (sendDestinationCatalog?.key !== sendDestinationCatalogKey ||
                sendDestinationCatalog.revision !== sendDestinationCatalogRevision)))
        )
          return
        initializedCrossChainSendScope.current = crossChainDraftScope
        if (requestedCrossChainRecipient) {
          swap.setRecipientAddress(requestedCrossChainRecipient)
          setUseCustomRecipient(true)
        }
        if (requestedCrossChainAmount) {
          try {
            if (
              BigInt(parseDisplayUnitAmount(requestedCrossChainAmount, sourceToken.decimals)) > 0n
            )
              swap.updateAmountIn(requestedCrossChainAmount)
          } catch {
            // Invalid drafts remain empty so the user can enter a valid amount.
          }
        }
        setHydratedCrossChainSendScope(crossChainDraftScope)
      } else if (!swap.tokenOut && requestedCrossChainDestinationToken) {
        swap.selectTokenOutForFlow(requestedCrossChainDestinationToken)
      } else if (
        swap.tokenOut &&
        (!isCrossChainSendDestination(sourceToken, swap.tokenOut, CROSS_CHAIN_SEND_CAPABILITIES) ||
          (privateDestinationSelectionRequested &&
            !isConfidentialSwapDestinationSupported(swap.tokenOut)))
      ) {
        swap.clearTokenOutForFlow()
      }
      return
    }
    const destinationScope = requestedDestinationAssetId
      ? `${walletSourcesScope}:${requestedDestinationAssetId}`
      : null
    const destinationRequest =
      destinationScope && initializedDestinationScope.current !== destinationScope
        ? requestedDestinationToken?.assetId
        : null
    const resolved = resolveSwapTokenSelection({
      tokens: pairSourceTokens,
      sameChainDestinationTokens: pairSameChainDestinations,
      crossChainDestinationTokens: pairCrossChainDestinations,
      walletSourceTokens: pairWalletSources,
      savedSelection: savedTokenSelection,
      requestedSourceAssetId: requestedSourceToken?.assetId,
      requestedDestinationAssetId: destinationRequest,
      selectedSourceAssetId: swap.selectedSourceAssetId,
      preferredSourceAssetId: preferredSwapSourceAssetId,
      preferredDestinationAssetId: shieldNativeZecSwap
        ? swap.destinationTokens.find(
            token =>
              token.blockchain === 'eth' && token.symbol.toUpperCase() === 'ETH' && token.isNative
          )?.assetId
        : undefined,
      allowUnownedDefaultSource: ordinarySwapRequested,
      preferStableDestination: privateSwapRequested,
      enabledChains: selectionSwapChains
    })
    if (
      swap.areTokensLoading &&
      !destinationRequest &&
      savedTokenSelection?.tokenInId &&
      isSwapAssetOnEnabledChain(savedTokenSelection.tokenInId, enabledSwapChains) &&
      !swap.sourceTokens.some(token => token.assetId === savedTokenSelection.tokenInId)
    )
      return
    if (!resolved) {
      if (privateSwapRequested && swap.tokenIn && !isSelectablePrivateSource(swap.tokenIn)) {
        swap.clearTokenPairForFlow()
      }
      return
    }
    const { tokenIn, tokenOut: destination } = resolved
    const tokenOut = destination && isDestinationEligible(destination, tokenIn) ? destination : null
    if (
      shouldWaitForSwapDestination({
        loading: swap.destinationTokensLoading,
        savedDestinationAssetId: destinationRequest ?? savedTokenSelection?.tokenOutId,
        resolvedDestinationAssetId: resolved.tokenOut?.assetId
      })
    ) {
      if (
        tokenIn &&
        (swap.tokenIn?.assetId !== tokenIn.assetId ||
          (destinationRequest && swap.tokenOut?.assetId !== destinationRequest))
      ) {
        swap.setProvisionalTokenIn(tokenIn)
      }
      return
    }
    if (!tokenIn) {
      if (privateSwapRequested && swap.tokenIn && !isSelectablePrivateSource(swap.tokenIn)) {
        swap.clearTokenPairForFlow()
        return
      }
      if (
        destinationRequest &&
        tokenOut &&
        (swap.tokenIn || swap.tokenOut?.assetId !== tokenOut.assetId)
      ) {
        swap.clearTokenPairForFlow()
        swap.selectTokenOutForFlow(tokenOut)
      }
      return
    }
    if (destinationRequest && tokenOut?.assetId === destinationRequest)
      initializedDestinationScope.current = destinationScope
    if (
      swap.tokenIn?.assetId === tokenIn.assetId &&
      swap.tokenOut?.assetId === tokenOut?.assetId &&
      swap.tokenOut?.rheaAddress === tokenOut?.rheaAddress
    )
      return
    swap.setTokenPair(tokenIn, tokenOut)
  }, [
    enabledSwapChains,
    selectionSwapChains,
    preferredSwapSourceAssetId,
    shieldNativeZecSwap,
    privateFundingDestinationToken,
    privateFundingDestinationChain,
    privateFundingDestinationAsset,
    privateFundingAmount,
    isPrivateFunding,
    crossChainSendRequested,
    lockedAssetFlowRequested,
    privateTransferRequested,
    privateTransferRecipient,
    crossChainWithdrawRoute,
    privateTransferAmount,
    publicPrivacySendRequested,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipient,
    currentNetwork,
    requestedSourceAssetId,
    requestedDestinationAssetId,
    requestedCrossChainDestinationToken?.assetId,
    sendDestinationCatalog,
    sendDestinationCatalogKey,
    sendDestinationCatalogRevision,
    requestedCrossChainRecipient,
    requestedCrossChainAmount,
    crossChainSendScopeMatches,
    crossChainDraftScope,
    requestedDestinationToken?.assetId,
    requestedSourceToken?.assetId,
    requestedSourceToken?.isNative,
    nearBalanceWithdrawRequested,
    privateFundingDestinationAsset,
    lockedSourceToken,
    privateTransferDestinationToken,
    privateTransferDestinationToken?.isNative,
    savedTokenSelection,
    swapPreferencesHydrated,
    swapPreferenceScope,
    swap.selectionReady,
    swap.areTokensLoading,
    swap.destinationTokensLoading,
    swap.sourceTokens,
    swap.destinationTokens,
    isDestinationEligible,
    privateSwapRequested,
    ordinarySwapRequested,
    restoreSavedSwapPair,
    sourceMode,
    isSelectablePrivateSource,
    pairSourceTokens,
    pairSameChainDestinations,
    pairCrossChainDestinations,
    pairWalletSources,
    swap.tokenIn?.assetId,
    swap.tokenIn?.isNative,
    swap.selectedSourceAssetId,
    swap.tokenIn?.decimals,
    swap.tokenOut?.assetId,
    swap.tokenOut?.isNative,
    swap.tokens,
    swap.setTokenPair,
    swap.setProvisionalTokenIn,
    swap.selectTokenIn,
    swap.selectTokenOutForFlow,
    swap.clearTokenOutForFlow,
    swap.clearTokenPairForFlow,
    walletSourcesLoading,
    walletSourcesScope,
    walletSwapSourceBalances,
    walletSwapSourceTokens
  ])

  return {
    pairSameChainDestinations,
    pairCrossChainDestinations
  }
}
