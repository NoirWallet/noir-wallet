import type { SwapSessionBindings } from '../types'
import {
  publishSwapPageFields,
  readSwapPageRefs,
  readSwapPageState,
  setSwapPageState
} from '../swap-page-store'
import { useMemo, useRef, useState, useEffect, useCallback } from 'react'
import {
  resolveWalletQuoteReceiveTarget,
  resolveWalletSwapSourceToken,
  quoteDepositTransferClient,
  type QuoteDepositExecutionMode
} from '@/popup/pages/swap/model/quote-deposit-transfer-client'
import {
  resolveConfidentialFundingDestinationToken,
  resolveScopedSwapZcashRecipient,
  resolveLockedWalletSwapSourceToken,
  isSamePublicPrivateSendDestination,
  isConfidentialSwapDestinationSupported,
  buildWalletSwapSourceBalances,
  resolveSwapSelectorBalanceMode,
  swapTokenBalanceKey
} from '@/popup/pages/swap/model/page-model'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import {
  canReverseSwapPair,
  isSwapAssetOnEnabledChain,
  isSameSwapTokenRouteIdentity
} from '@/popup/pages/swap/model/catalog-loading'
import {
  getCrossChainSendWalletAssetId,
  isCrossChainSendDestination,
  resolveCrossChainSendDestinationByWalletAssetId,
  getCrossChainSendTokenGroup,
  isCrossChainSendChainEnabled,
  isCrossChainSendRecipientValid
} from '@/popup/services/cross-chain-send-assets'
import { toWalletEvmSwapToken } from '@/popup/services/token-address-discovery'
import {
  getSwapDestinationTokens,
  findSavedSwapToken
} from '@/popup/pages/swap/model/token-selection'
import { rheaSwapClient } from '@/popup/pages/swap/client/rhea-swap-client'

export function useSwapDestinationTargets(__input: SwapSessionBindings) {
  const {
    storageV2Account,
    isZecDestination,
    receiveTargets,
    privateExecutionSupported,
    crossChainWithdrawRequested,
    privateSwapRequested,
    destinationModeSelection,
    supportsPrivateDestination,
    destinationWalletActionMode,
    privateFundingDestinationChain,
    privateFundingDestinationAsset,
    currentAccount,
    zecDestinationType,
    hasManagedZcashDestination,
    useCustomRecipient,
    zecRecipientSelection,
    crossChainWithdrawRoute,
    publicPrivacySendRoute,
    walletOwnedSource,
    walletSourceQuoteTarget,
    currentWallet,
    nativeZecConfidentialAvailable,
    sourcePrivateExecutionAddress,
    enabledSwapChains,
    requestedSourceAssetId,
    requestedDestinationAssetId,
    walletSwapSourceTokens,
    sendDestinationCatalog,
    sendDestinationCatalogKey,
    CROSS_CHAIN_SEND_CAPABILITIES,
    crossChainSendScopeMatches,
    sendDestinationSelection,
    sendDestinationSelectionScope,
    requestedSendDestinationChainId,
    selectedSendDestination,
    nearBalanceWithdrawRequested,
    restoredRecipientAssetId,
    setUseCustomRecipient,
    setSourceSelectorOpen,
    sourceMode,
    walletOwnedSourceBase,
    privateWalletOwnedSource,
    walletSourcesLoading,
    setSourceMode,
    setPrivateBalanceTransferReview,
    chainEndpointRuntimeKey,
    activeScopeRef,
    initializedPrivateFundingScope,
    setCombinedApprovalNetwork,
    setBackgroundCombinedProgress,
    initializedPrivateFundingAmountScope,
    initializedCrossChainSendScope,
    setHydratedCrossChainSendScope,
    setSubmittedApproval,
    setApprovalError,
    resetQuoteReview,
    setFundingSource,
    setShieldDestinationPickerOpen,
    setZecRecipientSelection,
    swapPreferencesHydrated,
    swapPreferenceScope,
    nativeConfidentialDestinationTokens,
    nativeNearIntentsCatalogSettled,
    savedTokenSelection,
    storeBalance,
    shieldSwapSelected
  } = __input
  const page = readSwapPageState()
  // Published earlier in this render. The snapshot itself stays untyped.
  const swap = page.swap as SwapSessionBindings['swap']
  const fundingSource = page.fundingSource as SwapSessionBindings['fundingSource']
  const portfolio = page.portfolio as SwapSessionBindings['portfolio']
  const nativeConfidentialDestinations =
    page.nativeConfidentialDestinations as SwapSessionBindings['nativeConfidentialDestinations']
  const {
    crossChainSendRequested,
    currentNetwork,
    effectiveAccountId,
    effectiveWalletId,
    executionSourceMode,
    isPrivateFunding,
    lockedAssetFlowRequested,
    ordinarySwapRequested,
    privateTransferRequested,
    publicPrivacySendRequested,
    shieldNativeZecSwap,
    walletSourcesScope
  } = page
  const {
    autoReviewStartedScope,
    combinedSwapConsent,
    lastRequestedQuoteKey,
    pendingQuoteTransfer,
    pendingRheaSigningQuote,
    quoteRequestSequence,
    reviewAfterQuoteRefresh
  } = readSwapPageRefs()
  const walletDestinationTarget = useMemo(
    () =>
      !isZecDestination && swap.tokenOut && portfolio
        ? resolveWalletQuoteReceiveTarget(swap.tokenOut, portfolio, receiveTargets)
        : null,
    [isZecDestination, swap.tokenOut, portfolio, receiveTargets]
  )
  const destinationPrivateExecutionAddress = useMemo(
    () =>
      privateExecutionSupported &&
      (walletDestinationTarget?.kind === 'evm' || walletDestinationTarget?.kind === 'near')
        ? storageV2Account?.networks.find(
            network => network.chain.id === walletDestinationTarget.chain.id
          )?.privateExecutionAddress
        : undefined,
    [privateExecutionSupported, storageV2Account, walletDestinationTarget]
  )
  const destinationMode: QuoteDepositExecutionMode = crossChainWithdrawRequested
    ? 'main'
    : ordinarySwapRequested
      ? executionSourceMode
      : privateSwapRequested
        ? destinationModeSelection && destinationModeSelection.scope === walletSourcesScope
          ? destinationModeSelection.mode
          : 'private'
        : destinationPrivateExecutionAddress &&
            swap.tokenOut &&
            supportsPrivateDestination(swap.tokenOut)
          ? destinationWalletActionMode.mode
          : 'main'
  const privateFundingDestinationToken = useMemo(
    () =>
      isPrivateFunding
        ? resolveConfidentialFundingDestinationToken({
            tokens: swap.destinationTokens,
            destinationChain: privateFundingDestinationChain,
            destinationAsset: privateFundingDestinationAsset,
            portfolio,
            receiveTargets
          })
        : null,
    [
      isPrivateFunding,
      privateFundingDestinationAsset,
      privateFundingDestinationChain,
      portfolio,
      receiveTargets,
      swap.destinationTokens
    ]
  )

  const managedDestinationAddress = isZecDestination
    ? currentAccount?.addresses[zecDestinationType]
    : ordinarySwapRequested && destinationMode === 'private'
      ? (walletDestinationTarget?.kind === 'evm' || walletDestinationTarget?.kind === 'near') &&
        swap.tokenOut &&
        supportsPrivateDestination(swap.tokenOut, 'private')
        ? destinationPrivateExecutionAddress
        : undefined
      : (isPrivateFunding &&
            (walletDestinationTarget?.kind === 'evm' ||
              walletDestinationTarget?.kind === 'near')) ||
          (destinationMode === 'private' && walletDestinationTarget?.kind === 'evm')
        ? destinationPrivateExecutionAddress
        : walletDestinationTarget?.address
  const requiresRecipientAddress =
    crossChainSendRequested ||
    (!isPrivateFunding &&
      !privateSwapRequested &&
      !ordinarySwapRequested &&
      (isZecDestination
        ? !hasManagedZcashDestination || useCustomRecipient
        : !walletDestinationTarget || useCustomRecipient))
  const unsupportedPrivateDestination = Boolean(
    swap.tokenOut &&
    (privateSwapRequested
      ? (swap.tokenOut.rheaChainId !== 'near' &&
          !isZecDestination &&
          !/^[1-9]\d*$/.test(swap.tokenOut.rheaChainId)) ||
        !supportsPrivateDestination(swap.tokenOut, destinationMode)
      : !useCustomRecipient &&
        destinationWalletActionMode.mode === 'private' &&
        destinationPrivateExecutionAddress &&
        !supportsPrivateDestination(swap.tokenOut))
  )
  const privateDestinationSelectionRequested =
    isPrivateFunding ||
    executionSourceMode === 'private' ||
    (!useCustomRecipient && destinationMode === 'private') ||
    unsupportedPrivateDestination
  const scopedZecRecipient = resolveScopedSwapZcashRecipient(
    zecRecipientSelection,
    walletSourcesScope,
    currentNetwork,
    publicPrivacySendRequested ? 'transparent' : undefined
  )
  const recipientError =
    isZecDestination && requiresRecipientAddress ? scopedZecRecipient.error : null
  const resolvedRecipientAddress = crossChainWithdrawRequested
    ? (crossChainWithdrawRoute?.recipient ?? '')
    : requiresRecipientAddress
      ? isZecDestination
        ? scopedZecRecipient.address
        : swap.recipientAddress
      : managedDestinationAddress || ''
  const publicPrivacySendRecipientReady =
    !publicPrivacySendRequested ||
    (publicPrivacySendRoute !== null &&
      (swap.isZecSource
        ? resolvedRecipientAddress === publicPrivacySendRoute.recipient
        : resolvedRecipientAddress.toLowerCase() ===
          publicPrivacySendRoute.recipient.toLowerCase()))
  const resolvedRefundAddress = swap.isZecSource
    ? shieldNativeZecSwap
      ? currentAccount?.addresses.transparent || ''
      : currentAccount?.addresses[fundingSource] || ''
    : !isPrivateFunding && executionSourceMode === 'private'
      ? walletOwnedSource?.refundAddress || ''
      : walletSourceQuoteTarget?.address || ''
  const publicPrivacySendFundingReady =
    !publicPrivacySendRequested ||
    (executionSourceMode === 'main' &&
      (swap.isZecSource
        ? fundingSource === 'transparent' &&
          Boolean(currentAccount?.addresses.transparent) &&
          !getFundingSourceUnavailableReason(currentWallet?.keySource, 'transparent')
        : walletOwnedSource?.family === 'near'
          ? walletOwnedSource.refundAddress === resolvedRefundAddress
          : walletOwnedSource?.family === 'evm' &&
            walletOwnedSource.refundAddress.toLowerCase() === resolvedRefundAddress.toLowerCase()))
  const reverseUnavailableReason =
    isPrivateFunding || privateTransferRequested
      ? 'Switching this transfer is unavailable'
      : !swap.tokenIn || !swap.tokenOut
        ? 'Select both assets first'
        : shieldNativeZecSwap
          ? !swap.isZecSource ||
            !nativeZecConfidentialAvailable ||
            !currentAccount?.addresses[fundingSource] ||
            !nativeConfidentialDestinations.some(
              asset => asset.asset.asset.id === swap.tokenOut?.assetId
            )
            ? 'A Confidential source and Zcash receive address are required'
            : null
          : requiresRecipientAddress || !resolvedRefundAddress
            ? 'A wallet source and receive account are required'
            : !isZecDestination && !walletDestinationTarget
              ? 'No receive account on the destination network'
              : swap.isZecSource && !hasManagedZcashDestination
                ? 'Zcash account unavailable'
                : executionSourceMode === 'private' &&
                    !swap.isZecSource &&
                    !sourcePrivateExecutionAddress
                  ? 'Incognito source account unavailable'
                  : destinationMode === 'private' &&
                      !isZecDestination &&
                      !destinationPrivateExecutionAddress
                    ? 'Incognito receive account unavailable'
                    : isZecDestination &&
                        getFundingSourceUnavailableReason(
                          currentWallet?.keySource,
                          zecDestinationType
                        )
                      ? 'Zcash funding source unavailable'
                      : unsupportedPrivateDestination
                        ? 'Destination cannot receive this swap'
                        : !canReverseSwapPair(swap.tokenIn, swap.tokenOut, enabledSwapChains)
                          ? 'Reverse source network is unavailable'
                          : null
  const canSwitchTokens = !swap.isSwitchingTokens && reverseUnavailableReason === null
  const reverseContext = JSON.stringify([
    walletSourcesScope,
    swap.tokenIn?.assetId,
    swap.tokenOut?.assetId,
    swap.amountIn,
    executionSourceMode,
    destinationMode,
    fundingSource,
    zecDestinationType,
    resolvedRefundAddress,
    resolvedRecipientAddress,
    requiresRecipientAddress
  ])
  const activeReverseContext = useRef(reverseContext)
  activeReverseContext.current = reverseContext
  const [reverseFailure, setReverseFailure] = useState<{ context: string; message: string } | null>(
    null
  )
  const reverseError = reverseFailure?.context === reverseContext ? reverseFailure.message : null
  useEffect(() => setReverseFailure(null), [reverseContext])
  const requestedSourceToken = useMemo(() => {
    if (!requestedSourceAssetId) return null
    if (!isSwapAssetOnEnabledChain(requestedSourceAssetId, enabledSwapChains)) return null
    // Managed tokens can be selected before their balance is in the portfolio.
    // Resolve chain + contract directly instead of requiring that balance first.
    const catalogToken = swap.sourceTokens.find(
      token => getCrossChainSendWalletAssetId(token) === requestedSourceAssetId
    )
    if (catalogToken) return catalogToken
    const resolved = resolveWalletSwapSourceToken(
      requestedSourceAssetId,
      swap.sourceTokens,
      portfolio,
      receiveTargets
    )
    if (resolved) {
      return swap.sourceTokens.find(token => token === resolved) ?? null
    }
    const asset = portfolio?.assets.find(candidate => candidate.asset.id === requestedSourceAssetId)
    return asset?.asset.namespace === 'erc20'
      ? toWalletEvmSwapToken({
          assetId: asset.asset.id,
          chainId: asset.asset.chainId,
          contractAddress: asset.asset.reference,
          metadata: asset.metadata
        })
      : null
  }, [requestedSourceAssetId, swap.sourceTokens, portfolio, receiveTargets, enabledSwapChains])
  const requestedDestinationToken = useMemo(
    () =>
      resolveWalletSwapSourceToken(
        requestedDestinationAssetId,
        swap.tokens,
        portfolio,
        receiveTargets
      ),
    [requestedDestinationAssetId, swap.tokens, portfolio, receiveTargets]
  )
  const lockedSourceToken = useMemo(
    () =>
      requestedSourceAssetId
        ? crossChainSendRequested
          ? requestedSourceToken
          : resolveLockedWalletSwapSourceToken({
              requestedToken: requestedSourceToken,
              sourceTokens: swap.sourceTokens,
              walletSourceTokens: walletSwapSourceTokens
            })
        : null,
    [
      crossChainSendRequested,
      requestedSourceAssetId,
      requestedSourceToken,
      swap.sourceTokens,
      walletSwapSourceTokens
    ]
  )
  const sendDestinationRows =
    sendDestinationCatalog?.key === sendDestinationCatalogKey
      ? sendDestinationCatalog.tokens
      : swap.destinationTokens
  const crossChainSendDestinations = useMemo(
    () =>
      crossChainSendRequested
        ? getSwapDestinationTokens(
            lockedSourceToken,
            swap.sourceTokens,
            sendDestinationRows
          ).filter(token =>
            isCrossChainSendDestination(lockedSourceToken, token, CROSS_CHAIN_SEND_CAPABILITIES)
          )
        : [],
    [crossChainSendRequested, lockedSourceToken, swap.sourceTokens, sendDestinationRows]
  )
  const requestedCrossChainDestinationToken = crossChainSendScopeMatches
    ? sendDestinationSelection?.scope === sendDestinationSelectionScope ||
      Boolean(requestedSendDestinationChainId)
      ? (crossChainSendDestinations.find(
          token => token.rheaChainId === selectedSendDestination?.descriptor.apiChainId
        ) ?? null)
      : requestedDestinationAssetId
        ? resolveCrossChainSendDestinationByWalletAssetId(
            lockedSourceToken,
            requestedDestinationAssetId,
            crossChainSendDestinations,
            CROSS_CHAIN_SEND_CAPABILITIES
          )
        : null
    : null
  const privateTransferDestinationToken = useMemo(
    () =>
      crossChainWithdrawRequested
        ? crossChainWithdrawRoute &&
          resolveConfidentialFundingDestinationToken({
            tokens: swap.destinationTokens,
            destinationChain: crossChainWithdrawRoute.destinationApiChainId,
            destinationAsset: crossChainWithdrawRoute.destinationAssetId,
            portfolio,
            receiveTargets
          })
        : nearBalanceWithdrawRequested
          ? resolveConfidentialFundingDestinationToken({
              tokens: swap.destinationTokens,
              destinationChain: 'near',
              destinationAsset: privateFundingDestinationAsset,
              portfolio,
              receiveTargets
            })
          : privateTransferRequested && lockedSourceToken
            ? swap.destinationTokens.find(token =>
                publicPrivacySendRequested
                  ? isSamePublicPrivateSendDestination(lockedSourceToken, token)
                  : token.assetId === lockedSourceToken.assetId &&
                    token.blockchain === lockedSourceToken.blockchain &&
                    isConfidentialSwapDestinationSupported(token)
              )
            : undefined,
    [
      crossChainWithdrawRequested,
      crossChainWithdrawRoute,
      nearBalanceWithdrawRequested,
      privateFundingDestinationAsset,
      portfolio,
      receiveTargets,
      privateTransferRequested,
      publicPrivacySendRequested,
      lockedSourceToken,
      swap.destinationTokens
    ]
  )
  const lockedSourceMatchesRequest = Boolean(
    !requestedSourceAssetId ||
    (lockedSourceToken && isSameSwapTokenRouteIdentity(swap.tokenIn, lockedSourceToken))
  )
  const lockedDestinationMatchesRequest = Boolean(
    !lockedAssetFlowRequested ||
    (isPrivateFunding
      ? privateFundingDestinationToken &&
        isSameSwapTokenRouteIdentity(swap.tokenOut, privateFundingDestinationToken)
      : crossChainWithdrawRequested
        ? privateTransferDestinationToken &&
          swap.tokenOut?.rheaChainId === privateTransferDestinationToken.rheaChainId &&
          swap.tokenOut.rheaAddress === privateTransferDestinationToken.rheaAddress
        : nearBalanceWithdrawRequested
          ? privateTransferDestinationToken &&
            isSameSwapTokenRouteIdentity(swap.tokenOut, privateTransferDestinationToken)
          : lockedSourceToken &&
            swap.tokenOut?.assetId === lockedSourceToken.assetId &&
            swap.tokenOut.blockchain === lockedSourceToken.blockchain)
  )
  const lockedAssetFlowReady = lockedSourceMatchesRequest && lockedDestinationMatchesRequest
  const lockedAssetSelectionPending = Boolean(
    lockedSourceToken &&
    (privateTransferRequested ? privateTransferDestinationToken : privateFundingDestinationToken) &&
    !lockedAssetFlowReady
  )
  const crossChainSendSourceReady = Boolean(
    requestedSourceAssetId &&
    lockedSourceMatchesRequest &&
    swap.tokenIn &&
    getCrossChainSendTokenGroup(swap.tokenIn) &&
    isCrossChainSendChainEnabled(swap.tokenIn, CROSS_CHAIN_SEND_CAPABILITIES)
  )
  const crossChainSendDestinationReady = Boolean(
    swap.tokenOut &&
    isCrossChainSendDestination(swap.tokenIn, swap.tokenOut, CROSS_CHAIN_SEND_CAPABILITIES)
  )
  const crossChainSendRecipientReady = isCrossChainSendRecipientValid(
    swap.tokenOut,
    resolvedRecipientAddress
  )

  useEffect(() => {
    const restoredAssetId = restoredRecipientAssetId.current
    restoredRecipientAssetId.current = null
    if (restoredAssetId !== null && restoredAssetId === swap.tokenOut?.assetId) return
    setUseCustomRecipient(privateTransferRequested || crossChainSendRequested)
  }, [privateTransferRequested, crossChainSendRequested, swap.tokenOut?.assetId])

  useEffect(() => {
    if (
      isPrivateFunding ||
      privateTransferRequested ||
      (!crossChainSendRequested && swap.selectedSourceAssetId !== null) ||
      !requestedSourceToken ||
      swap.tokenIn?.assetId === requestedSourceToken.assetId
    ) {
      return
    }
    swap.selectTokenIn(requestedSourceToken, false)
  }, [
    isPrivateFunding,
    privateTransferRequested,
    crossChainSendRequested,
    swap.selectedSourceAssetId,
    requestedSourceToken,
    swap.selectTokenIn,
    swap.sourceTokens,
    swap.tokenIn?.assetId
  ])

  useEffect(() => {
    if (swap.isZecSource) setSourceSelectorOpen(false)
  }, [swap.isZecSource])

  useEffect(() => {
    if (
      (sourceMode === 'private' || (privateTransferRequested && !publicPrivacySendRequested)) &&
      walletOwnedSourceBase?.family === 'evm' &&
      !privateWalletOwnedSource &&
      !walletSourcesLoading
    ) {
      if (!privateTransferRequested && !crossChainSendRequested) setSourceMode('main')
      setSwapPageState({ maxSelected: false })
      swap.updateAmountIn('')
    }
  }, [
    privateWalletOwnedSource,
    setSourceMode,
    sourceMode,
    privateTransferRequested,
    publicPrivacySendRequested,
    crossChainSendRequested,
    swap.updateAmountIn,
    walletOwnedSourceBase?.family,
    walletSourcesLoading
  ])

  const discardPreparedQuoteTransfer = useCallback(async () => {
    const prepared = pendingQuoteTransfer.current
    const signingQuote = pendingRheaSigningQuote.current
    pendingQuoteTransfer.current = null
    pendingRheaSigningQuote.current = null
    setSwapPageState({
      preparedQuoteTransfer: null,
      pendingRheaEvmAfterApproval: null,
      rheaSigningReview: null
    })
    setPrivateBalanceTransferReview(null)
    await Promise.all([
      prepared ? quoteDepositTransferClient.reject(prepared).catch(() => {}) : Promise.resolve(),
      signingQuote
        ? (signingQuote.kind === 'evm-signature'
            ? rheaSwapClient.cancelEvmSignature(signingQuote.quoteHandle)
            : signingQuote.kind === 'solana-transaction'
              ? rheaSwapClient.cancelSolanaTransaction(signingQuote.quoteHandle)
              : rheaSwapClient.cancelNearTransactionBatch(signingQuote.quoteHandle)
          ).catch(() => {})
        : Promise.resolve()
    ])
  }, [])

  useEffect(() => {
    const activeScope =
      effectiveWalletId && effectiveAccountId
        ? `${currentNetwork}:${effectiveWalletId}:${effectiveAccountId}:${chainEndpointRuntimeKey}`
        : null
    const previousScope = activeScopeRef.current
    activeScopeRef.current = activeScope
    if (previousScope === undefined || previousScope === activeScope) return

    quoteRequestSequence.current += 1
    initializedPrivateFundingScope.current = null
    combinedSwapConsent.current = null
    setCombinedApprovalNetwork(null)
    setBackgroundCombinedProgress(null)
    initializedPrivateFundingAmountScope.current = null
    initializedCrossChainSendScope.current = null
    setHydratedCrossChainSendScope(null)
    setSwapPageState({ isPrivateFundingSubmitting: false, transferPreparationError: null })
    setSubmittedApproval(null)
    setApprovalError(null)
    resetQuoteReview()
    void discardPreparedQuoteTransfer()
    setSwapPageState({ viewStep: 'input', quoteResult: null, liveQuoteKey: null })
    lastRequestedQuoteKey.current = null
    reviewAfterQuoteRefresh.current = null
    autoReviewStartedScope.current = null
    setSwapPageState({ maxSelected: false })
    setFundingSource('shielded')
    setShieldDestinationPickerOpen(false)
    swap.resetSwap()
    setZecRecipientSelection({ scope: activeScope, address: '' })
  }, [
    effectiveWalletId,
    effectiveAccountId,
    chainEndpointRuntimeKey,
    currentNetwork,
    discardPreparedQuoteTransfer,
    resetQuoteReview,
    swap.resetSwap
  ])

  const initializedNativeDestinationScope = useRef<string | null>(null)
  useEffect(() => {
    if (!shieldNativeZecSwap) {
      initializedNativeDestinationScope.current = null
      return
    }
    if (
      !swapPreferencesHydrated ||
      !swapPreferenceScope ||
      !swap.selectionReady ||
      !swap.isZecSource ||
      nativeConfidentialDestinationTokens.length === 0
    )
      return
    const restoring = initializedNativeDestinationScope.current !== swapPreferenceScope
    const preferred = restoring
      ? findSavedSwapToken(
          nativeConfidentialDestinationTokens,
          requestedDestinationAssetId ?? savedTokenSelection?.tokenOutId
        )
      : undefined
    if (restoring && !preferred && !nativeNearIntentsCatalogSettled) return
    const selected =
      preferred ??
      findSavedSwapToken(nativeConfidentialDestinationTokens, swap.tokenOut?.assetId) ??
      nativeConfidentialDestinationTokens.find(
        token => token.blockchain === 'eth' && token.isNative
      ) ??
      nativeConfidentialDestinationTokens[0]
    if (!selected) return
    initializedNativeDestinationScope.current = swapPreferenceScope
    if (swap.tokenOut?.assetId !== selected.assetId || swap.tokenOut.isDisplaySeed)
      swap.selectTokenOutForFlow(selected)
  }, [
    shieldNativeZecSwap,
    swapPreferencesHydrated,
    swapPreferenceScope,
    swap.selectionReady,
    swap.isZecSource,
    swap.tokenOut,
    swap.selectTokenOutForFlow,
    nativeConfidentialDestinationTokens,
    nativeNearIntentsCatalogSettled,
    savedTokenSelection?.tokenOutId,
    requestedDestinationAssetId
  ])
  const awaitingNativeDestinationRestore =
    shieldNativeZecSwap &&
    (!swapPreferencesHydrated ||
      !swap.selectionReady ||
      (initializedNativeDestinationScope.current !== swapPreferenceScope &&
        (!nativeNearIntentsCatalogSettled ||
          (swap.tokenOut?.assetId !== savedTokenSelection?.tokenOutId &&
            nativeConfidentialDestinationTokens.some(
              token => token.assetId === savedTokenSelection?.tokenOutId
            )))))

  const destinationTokenBalance = useMemo(() => {
    if (!swap.tokenOut) return undefined
    const mode = resolveSwapSelectorBalanceMode({
      purpose: 'out',
      sourceMode: executionSourceMode === 'private' ? 'private' : 'main',
      destinationMode: isPrivateFunding ? 'private' : destinationMode,
      isPrivateFunding,
      externalRecipient: requiresRecipientAddress
    })
    if (!mode) return undefined
    const zcashAvailable = getFundingBalance(
      storeBalance,
      privateSwapRequested
        ? 'shielded'
        : ordinarySwapRequested && !shieldSwapSelected
          ? 'transparent'
          : zecDestinationType
    ).available
    return buildWalletSwapSourceBalances({
      tokens: [swap.tokenOut],
      portfolio,
      receiveTargets,
      zcashAvailable,
      evmExecutionMode: mode
    }).get(swapTokenBalanceKey(swap.tokenOut))
  }, [
    destinationMode,
    executionSourceMode,
    isPrivateFunding,
    ordinarySwapRequested,
    portfolio,
    privateSwapRequested,
    receiveTargets,
    requiresRecipientAddress,
    shieldSwapSelected,
    storeBalance,
    swap.tokenOut,
    zecDestinationType
  ])

  publishSwapPageFields(
    {
      destinationMode,
      discardPreparedQuoteTransfer,
      requiresRecipientAddress,
      resolvedRecipientAddress,
      walletDestinationTarget
    },
    [
      'destinationMode',
      'discardPreparedQuoteTransfer',
      'requiresRecipientAddress',
      'resolvedRecipientAddress',
      'walletDestinationTarget'
    ]
  )

  return {
    destinationPrivateExecutionAddress,
    privateFundingDestinationToken,
    unsupportedPrivateDestination,
    privateDestinationSelectionRequested,
    destinationTokenBalance,
    recipientError,
    publicPrivacySendRecipientReady,
    resolvedRefundAddress,
    publicPrivacySendFundingReady,
    reverseUnavailableReason,
    canSwitchTokens,
    reverseContext,
    activeReverseContext,
    setReverseFailure,
    reverseError,
    requestedSourceToken,
    requestedDestinationToken,
    lockedSourceToken,
    requestedCrossChainDestinationToken,
    privateTransferDestinationToken,
    lockedAssetFlowReady,
    lockedAssetSelectionPending,
    crossChainSendSourceReady,
    crossChainSendDestinationReady,
    crossChainSendRecipientReady,
    initializedNativeDestinationScope,
    awaitingNativeDestinationRestore
  }
}
