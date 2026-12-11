import { getZcashTokenPickerChain } from '@/popup/pages/shield/model/transfer'
import {
  shieldSwapZecSourceParam,
  type ShieldSwapZecSourceKind
} from '@/popup/pages/shield/model/swap-zec-sources'
import { useCallback, useEffect, useRef, useTransition } from 'react'
import { useNavigate } from '../../../provider/Router'
import { isZecToken } from '../utils/helper'
import type { RheaSwapToken } from '@/services/swap/providers/rhea'
import { useSwapPreferences } from '@/store/swap-store'
import type { BalanceDomain } from '../../../components/account/BalanceDomainTabs'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import {
  createSwapTokenPreferenceScope,
  isSameSwapAsset
} from '@/popup/pages/swap/model/token-selection'
import { getRheaSwapErrorMessage } from '@/popup/pages/swap/client/rhea/errors'
import {
  resolveNativeZecNearIntentsDestination,
  resolveSwapRecipientChainId
} from '@/popup/pages/swap/model/page-model'

import { readSwapInput, readSwapPageRefs, setSwapPageState } from '../swap-page-store'
import { buildSwapTokenSelectorRequest } from '../utils/swap-token-selector-request'
import { openSwapTokenSelector } from '../views/swap-token-catalog'
import { CROSS_CHAIN_SEND_CAPABILITIES } from './use-swap-session'

export function useSwapTokenActions(exclusive: Record<string, any>, locals: Record<string, any>) {
  const { navigate } = useNavigate()
  const input = readSwapInput(exclusive)
  const {
    canSwitchTokens,
    reverseContext,
    setReverseFailure,
    shieldNativeZecSwap,
    swap,
    searchParams,
    fundingSource,
    shieldSourceInitialized,
    setShieldZecSource,
    destinationMode,
    executionSourceMode,
    activeReverseContext,
    requestedDestinationAssetId,
    initializedDestinationScope,
    walletSourcesScope,
    isZecDestination,
    setSourceMode,
    destinationWalletActionMode,
    setDestinationModeSelection,
    ordinarySwapRequested,
    setFundingSource,
    zecDestinationType,
    sourceMode,
    shieldSwapSelected,
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork,
    portfolio,
    nativeNearIntentsManagedAssets,
    nativeNearIntentsCatalog,
    nativeConfidentialDestinations,
    discardPreparedQuoteTransfer,
    useSharedSwapPair,
    currentWalletId,
    currentAccountId,
    setShieldDestinationPickerOpen,
    setShieldPickerNetwork,
    setShieldZecPickerOpen,
    crossChainSendRequested,
    privateDestinationSelectionRequested,
    isPrivateFunding,
    requiresRecipientAddress,
    privateSwapRequested,
    storageV2Account,
    supportsPrivateDestination,
    hasManagedZcashDestination,
    isSelectablePrivateSource,
    selectionSwapChains,
    shieldZecSourceOptions,
    swapPreferenceScope,
    setShieldSwapSelected,
    accountNetworksReady,
    shieldZecSource,
    committedBalanceDomain,
    availableBalanceDomains,
    setAmountFocusToken,
    activeSharedPair,
    swapPreferencesHydrated,
    defaultShieldZecSource,
    viewStep,
    shieldBusy,
    shieldReviewing,
    isPreparingReview,
    isSending
  } = input
  const { lastRequestedQuoteKey, quoteRequestSequence, reviewAfterQuoteRefresh } =
    readSwapPageRefs()
  const { handleSourceModeChange, resumingApprovalReview } = locals
  const handleSwitchTokens = useCallback(() => {
    if (!canSwitchTokens) return
    const context = reverseContext
    setReverseFailure(null)
    if (shieldNativeZecSwap && swap.isZecSource && swap.tokenOut) {
      const params = new URLSearchParams(searchParams)
      params.set('source', swap.tokenOut.assetId)
      params.delete('assetId')
      params.delete('destination')
      params.set('balanceDomain', 'shield')
      params.set('shieldZecSource', 'intents')
      params.set('nativeZecDestination', fundingSource)
      shieldSourceInitialized.current = true
      setShieldZecSource('intents')
      navigate(`/swap?${params.toString()}`, { replace: true })
      return
    }
    const reversedSourceMode = destinationMode
    const reversedDestinationMode = executionSourceMode
    void swap
      .switchTokens({
        isCancelled: () => activeReverseContext.current !== context,
        onReversed: () => {
          if (requestedDestinationAssetId)
            initializedDestinationScope.current = `${walletSourcesScope}:${requestedDestinationAssetId}`
          reviewAfterQuoteRefresh.current = null
          setSwapPageState({ maxSelected: false })
          if (!isZecDestination) setSourceMode(reversedSourceMode)
          if (!swap.isZecSource) {
            destinationWalletActionMode.setMode(reversedDestinationMode)
            if (reversedSourceMode === 'private' && walletSourcesScope) {
              setDestinationModeSelection({
                scope: walletSourcesScope,
                mode: reversedDestinationMode
              })
            }
          }
          if (isZecDestination && !ordinarySwapRequested) setFundingSource(zecDestinationType)
        }
      })
      .catch((error: unknown) => {
        if (activeReverseContext.current === context)
          setReverseFailure({ context, message: getRheaSwapErrorMessage(error) })
      })
  }, [
    canSwitchTokens,
    shieldNativeZecSwap,
    searchParams,
    navigate,
    swap.tokenOut,
    destinationMode,
    executionSourceMode,
    fundingSource,
    isZecDestination,
    ordinarySwapRequested,
    reverseContext,
    requestedDestinationAssetId,
    destinationWalletActionMode.setMode,
    setSourceMode,
    walletSourcesScope,
    sourceMode,
    zecDestinationType,
    swap.isZecSource,
    swap.tokenIn,
    swap.switchTokens
  ])

  const selectNativeZecSource = useCallback(
    (source: 'transparent' | 'shielded', destination?: RheaSwapToken) => {
      if (!shieldSwapSelected && sourceMode === 'private' && source === 'transparent') return
      const zec = swap.sourceTokens.find(isZecToken)
      const zecAssetId = zec?.assetId ?? ZEC_ZCASH_ASSET
      const targetScope = createSwapTokenPreferenceScope(
        effectiveWalletId,
        effectiveAccountId,
        currentNetwork
      )
      const canKeepTarget = (token: (typeof swap.tokens)[number]) =>
        token.assetId !== zecAssetId &&
        (!shieldSwapSelected ||
          resolveNativeZecNearIntentsDestination(
            token,
            portfolio,
            currentNetwork,
            nativeNearIntentsManagedAssets,
            nativeNearIntentsCatalog,
            nativeConfidentialDestinations
          ) !== null)
      const targetToken =
        destination ?? (swap.tokenOut && canKeepTarget(swap.tokenOut) ? swap.tokenOut : null)
      if (targetScope) {
        const preferences = useSwapPreferences.getState()
        preferences.setSavedSwapToken(targetScope, 'in', { assetId: zecAssetId, symbol: 'ZEC' })
        if (destination) preferences.setSavedSwapToken(targetScope, 'out', destination)
      }
      quoteRequestSequence.current += 1
      reviewAfterQuoteRefresh.current = null
      void discardPreparedQuoteTransfer()
      setSwapPageState({
        quoteResult: null,
        rheaReview: null,
        liveQuoteKey: null,
        quoteReceivedAt: null
      })
      lastRequestedQuoteKey.current = null
      swap.setAmountOut('')
      swap.setDepositAddress('')
      swap.setQuoteError(null)
      swap.setIsQuoting(false)
      if (zec) swap.selectTokenPairForModeChange(zec, targetToken)
      else swap.clearTokenPairForFlow()
      setSwapPageState({ maxSelected: false })
      if (shieldSwapSelected) setSourceMode('main')
      setFundingSource(source)
      shieldSourceInitialized.current = true
      if (shieldSwapSelected)
        setShieldZecSource(source === 'shielded' ? 'native-shielded' : 'native-transparent')
      const params = new URLSearchParams(searchParams)
      params.delete('nativeZecDestination')
      if ((!useSharedSwapPair || shieldSwapSelected) && targetToken)
        params.set('destination', targetToken.assetId)
      else params.delete('destination')
      if (!useSharedSwapPair) params.set('source', zecAssetId)
      else params.delete('source')
      params.delete('assetId')
      params.set(
        'balanceDomain',
        shieldSwapSelected ? 'shield' : sourceMode === 'private' ? 'private' : 'public'
      )
      if (shieldSwapSelected) {
        params.delete('fundingSource')
        params.set('shieldZecSource', source === 'shielded' ? 'native' : 'native-transparent')
      } else {
        params.set('fundingSource', source)
        params.delete('shieldZecSource')
      }
      if (effectiveWalletId && effectiveAccountId) {
        params.set('sourceWalletId', effectiveWalletId)
        params.set('sourceAccountId', effectiveAccountId)
      }
      navigate(`/swap?${params.toString()}`, { replace: true })
    },
    [
      discardPreparedQuoteTransfer,
      setSourceMode,
      swap,
      searchParams,
      effectiveWalletId,
      effectiveAccountId,
      currentWalletId,
      currentAccountId,
      currentNetwork,
      sourceMode,
      shieldSwapSelected,
      useSharedSwapPair,
      portfolio,
      nativeNearIntentsManagedAssets,
      nativeNearIntentsCatalog,
      nativeConfidentialDestinations,
      navigate
    ]
  )

  const handleSelectToken = useCallback(
    async (type: 'in' | 'out') => {
      if (type === 'out' && shieldNativeZecSwap && swap.isZecSource) {
        setShieldDestinationPickerOpen(true)
        return
      }
      if (type === 'in' && shieldNativeZecSwap) {
        setShieldPickerNetwork(
          swap.isZecSource
            ? getZcashTokenPickerChain(currentNetwork).chainId
            : swap.tokenIn
              ? (resolveSwapRecipientChainId(swap.tokenIn, currentNetwork) ?? 'all')
              : 'all'
        )
        setShieldZecPickerOpen(true)
        return
      }
      if (crossChainSendRequested && type === 'in') return
      await openSwapTokenSelector(close =>
        buildSwapTokenSelectorRequest(
          {
            purpose: type,
            canSwitchTokens,
            capabilities: CROSS_CHAIN_SEND_CAPABILITIES,
            crossChainSendRequested,
            currentNetwork,
            destinationMode,
            destinationTokens: swap.destinationTokens,
            effectiveAccountId,
            effectiveWalletId,
            executionSourceMode,
            fundingSource,
            hasManagedZcashDestination,
            isPrivateFunding,
            isSelectablePrivateSource,
            loadSelectorTokens: swap.loadSelectorTokens,
            nativeConfidentialDestinations,
            nativeNearIntentsCatalog,
            nativeNearIntentsManagedAssets,
            ordinarySwapRequested,
            portfolio,
            privateDestinationSelectionRequested,
            privateSwapRequested,
            requiresRecipientAddress,
            selectionSwapChains,
            shieldNativeZecSwap,
            shieldSwapSelected,
            sourceTokens: swap.sourceTokens,
            storageV2Account,
            supportsPrivateDestination,
            tokenIn: swap.tokenIn,
            tokenOut: swap.tokenOut,
            walletSourcesScope,
            zecDestinationType
          },
          {
            close,
            clearPendingQuote: () => {
              reviewAfterQuoteRefresh.current = null
              setSwapPageState({ maxSelected: false })
            },
            rememberRequestedDestination: () => {
              if (requestedDestinationAssetId)
                initializedDestinationScope.current = `${walletSourcesScope}:${requestedDestinationAssetId}`
            },
            selectTokenIn: token => {
              swap.selectTokenIn(token)
            },
            selectTokenOut: token => {
              swap.selectTokenOut(token)
            },
            switchTokens: handleSwitchTokens
          }
        )
      )
    },
    [
      swap,
      canSwitchTokens,
      handleSwitchTokens,
      effectiveWalletId,
      effectiveAccountId,
      currentNetwork,
      portfolio,
      isPrivateFunding,
      executionSourceMode,
      destinationMode,
      requiresRecipientAddress,
      crossChainSendRequested,
      privateDestinationSelectionRequested,
      privateSwapRequested,
      ordinarySwapRequested,
      hasManagedZcashDestination,
      supportsPrivateDestination,
      isSelectablePrivateSource,
      selectionSwapChains,
      zecDestinationType,
      nativeNearIntentsManagedAssets,
      nativeNearIntentsCatalog,
      nativeConfidentialDestinations,
      shieldNativeZecSwap,
      shieldSwapSelected,
      fundingSource,
      requestedDestinationAssetId,
      walletSourcesScope,
      setShieldDestinationPickerOpen,
      setShieldPickerNetwork,
      setShieldZecPickerOpen
    ]
  )

  const updateShieldZecSourceInUrl = useCallback(
    (kind: ShieldSwapZecSourceKind, sourceAssetId: string) => {
      const params = new URLSearchParams(searchParams)
      params.delete('assetId')
      if (!useSharedSwapPair) params.set('source', sourceAssetId)
      else params.delete('source')
      if (shieldNativeZecSwap && kind === 'intents') params.delete('destination')
      params.set('balanceDomain', 'shield')
      params.set('shieldZecSource', shieldSwapZecSourceParam(kind))
      if (effectiveWalletId && effectiveAccountId) {
        params.set('sourceWalletId', effectiveWalletId)
        params.set('sourceAccountId', effectiveAccountId)
      }
      navigate(`/swap?${params.toString()}`, { replace: true })
    },
    [
      effectiveAccountId,
      effectiveWalletId,
      navigate,
      searchParams,
      shieldNativeZecSwap,
      useSharedSwapPair
    ]
  )

  const activateShieldNativeZecSwap = useCallback(() => {
    selectNativeZecSource('shielded')
  }, [selectNativeZecSource])

  const activateShieldNearIntentsZecSwap = useCallback(() => {
    const sourceAssetId = shieldZecSourceOptions.find(
      (option: any) => option.kind === 'intents'
    )?.intentsWalletAssetId
    if (!sourceAssetId) return
    if (swapPreferenceScope)
      useSwapPreferences
        .getState()
        .setSavedSwapToken(swapPreferenceScope, 'in', { assetId: ZEC_ZCASH_ASSET, symbol: 'ZEC' })
    shieldSourceInitialized.current = true
    setShieldZecSource('intents')
    setShieldSwapSelected(true)
    updateShieldZecSourceInUrl('intents', sourceAssetId)
  }, [shieldZecSourceOptions, swapPreferenceScope, updateShieldZecSourceInUrl])

  useEffect(() => {
    if (!shieldNativeZecSwap || !ordinarySwapRequested) return
    setFundingSource(shieldZecSource === 'native-transparent' ? 'transparent' : 'shielded')
    const zec = swap.sourceTokens.find(isZecToken)
    if (zec && swap.tokenIn?.assetId !== zec.assetId) swap.selectTokenIn(zec, false)
  }, [
    swap.isZecSource,
    swap.tokenOut,
    shieldNativeZecSwap,
    shieldZecSource,
    ordinarySwapRequested,
    swap.tokenIn?.assetId,
    swap.selectTokenIn,
    swap.sourceTokens,
    swap.tokens
  ])

  const [balanceDomainPending, startBalanceDomainTransition] = useTransition()

  const lastRequestedBalanceDomain = useRef(committedBalanceDomain)

  useEffect(() => {
    if (!balanceDomainPending) lastRequestedBalanceDomain.current = committedBalanceDomain
  }, [balanceDomainPending, committedBalanceDomain])

  const applyBalanceDomainChange = (domain: BalanceDomain) => {
    if (!availableBalanceDomains.includes(domain)) return
    setAmountFocusToken((value: number) => value + 1)
    if (domain === 'shield') {
      handleSourceModeChange('main', true)
      setShieldSwapSelected(true)
      if (
        (!shieldSourceInitialized.current ||
          (activeSharedPair && !isSameSwapAsset(ZEC_ZCASH_ASSET, activeSharedPair.tokenInId))) &&
        accountNetworksReady &&
        swapPreferencesHydrated &&
        swapPreferenceScope
      ) {
        shieldSourceInitialized.current = true
        setShieldZecSource(defaultShieldZecSource)
      }
      return
    }
    setShieldSwapSelected(false)
    if (domain === 'public') {
      handleSourceModeChange('main', true)
      return
    }
    handleSourceModeChange('private', true)
  }

  const handleBalanceDomainChange = (domain: BalanceDomain) => {
    if (
      !ordinarySwapRequested ||
      viewStep !== 'input' ||
      !availableBalanceDomains.includes(domain) ||
      lastRequestedBalanceDomain.current === domain ||
      balanceDomainPending ||
      shieldBusy ||
      shieldReviewing ||
      isPreparingReview ||
      isSending ||
      resumingApprovalReview
    )
      return
    lastRequestedBalanceDomain.current = domain
    startBalanceDomainTransition(() => {
      applyBalanceDomainChange(domain)
    })
  }
  return {
    handleSwitchTokens,
    selectNativeZecSource,
    handleSelectToken,
    activateShieldNativeZecSwap,
    activateShieldNearIntentsZecSwap,
    balanceDomainPending,
    handleBalanceDomainChange
  }
}
