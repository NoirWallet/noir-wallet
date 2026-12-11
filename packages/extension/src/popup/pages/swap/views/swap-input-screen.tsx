import { SwapInputView } from './swap-input-view'
import { CrossChainSendFormView } from '../../../components/transaction/CrossChainSendFormView'
import {
  buildCrossChainSendNetworkOptions,
  getCrossChainSendRouteCost
} from '@/popup/services/cross-chain-send-assets'
import { QuoteFeeAmount } from '../../../components/transaction/QuoteFeeAmount'
import { safeBig } from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { findSavedSwapToken } from '@/popup/pages/swap/model/token-selection'
import { swapTokenBalanceKey } from '@/popup/pages/swap/model/page-model'
import { getEnabledSwapChains } from '@/popup/pages/swap/model/catalog-loading'
import {
  isRheaSwapQuoteFresh,
  resolveNativeZecNearIntentsDestination
} from '@/popup/pages/swap/model/page-model'
import {
  resolveCrossChainSendQuoteError,
  resolveSwapInputActionLabel,
  resolveSwapInputQuoteError
} from '../utils/swap-page-view-model'
import { readSwapPageRefs, readSwapPageView, setSwapPageState } from '../swap-page-store'
import type { SwapPageSources } from '../types'

export function renderSwapInput({
  actions,
  crossChainSend,
  crossChainSendMode,
  navigate,
  session,
  sharedSendLayout
}: SwapPageSources & {
  readonly navigate: (path: string, options?: { replace?: boolean }) => void
  readonly sharedSendLayout: boolean
}) {
  const {
    crossChainSendRequested,
    currentNetwork,
    destinationMode,
    effectiveAccountId,
    effectiveWalletId,
    executionSourceMode,
    fundingSource,
    hasInsufficientFunds,
    isPreparingReview,
    isPrivateFunding,
    isPrivateFundingSubmitting,
    liveQuoteKey,
    liveQuoteRequest,
    nativeConfidentialDestinations,
    nativeNearIntentsCatalog,
    nativeNearIntentsManagedAssets,
    nativeNearIntentsQuote,
    nativeNearIntentsQuoteReady,
    nativeNearIntentsRequest,
    networkFeeTier,
    ordinarySwapRequested,
    portfolio,
    privateFundingRequestId,
    privateTransferRequested,
    quoteResult,
    quoteRetryable,
    requiresRecipientAddress,
    resolvedRecipientAddress,
    reviewLiveQuote,
    nativeNearIntentsRoute,
    shieldNativeZecSwap,
    swap,
    walletDestinationTarget
  } = readSwapPageView()
  const {
    accountNetworksError,
    accountNetworksLoading,
    activeSharedPair,
    amountFocusToken,
    applyMaximum,
    awaitingNativeDestinationRestore,
    canSwitchTokens,
    confidentialShieldAvailable,
    crossChainDraftPending,
    crossChainPrivateSourceUnavailable,
    crossChainRouteDisplay,
    crossChainSendDestinationReady,
    crossChainSendDraft,
    crossChainSendRecipientReady,
    crossChainSendScopeMatches,
    currentAccount,
    currentWallet,
    displaySharedPair,
    displayedFeeLoading,
    expiredPrepareRetryKey,
    feeIsApproximate,
    initializedNativeDestinationScope,
    isZecDestination,
    lockedSourceToken,
    maximumButtonAmount,
    nativeConfidentialDestinationTokens,
    nativeNearIntentsCatalogSettled,
    nativeZecConfidentialAvailable,
    nativeZecShieldAvailable,
    nearIncognitoFundingError,
    nearKeyUnsupported,
    networkFee,
    pairCrossChainDestinations,
    pairSameChainDestinations,
    privateFundingDestinationToken,
    privateFundingMinimumRaw,
    privateSwapRequested,
    recipientError,
    refreshAccountNetworks,
    requestedCrossChainDestinationToken,
    requestedSourceAssetId,
    resolvedRefundAddress,
    returnFromCrossChainSend,
    reverseError,
    reverseUnavailableReason,
    selectedSendDestination,
    selectedSendDestinationChainId,
    sendDestinationCandidates,
    sendDestinationCatalog,
    sendDestinationCatalogKey,
    sendDestinationCatalogRevision,
    sendDestinationSelectionScope,
    sendDestinationSupport,
    sendSourceAssetId,
    setDestinationSelectorOpen,
    setSendDestinationCatalogRevision,
    setSendDestinationSelection,
    sharedDestinationMatches,
    sharedPairMatches,
    sharedSourceMatches,
    shieldSwapSelected,
    spendableBalance,
    storageV2Account,
    supportsPrivateDestination,
    swapFeeError,
    swapPreferenceScope,
    unsupportedPrivateDestination,
    walletOwnedSource,
    walletSourcesLoading,
    zcashAmountErrorCopy,
    zcashFundingBalance,
    zcashSyncActionStatus,
    zecDestinationType
  } = session
  const listedSourceBalance = swap.tokenIn
    ? session.walletSwapSourceBalances?.get(swapTokenBalanceKey(swap.tokenIn))
    : undefined
  const displayedSpendableBalance =
    spendableBalance === '—' && listedSourceBalance ? listedSourceBalance : spendableBalance
  const destinationTokenBalance = session.destinationTokenBalance as string | undefined
  const {
    handleRecipientAddressChange,
    handleRefreshProviderRoutes,
    handleSelectProviderRoute,
    handleSelectRecipient,
    handleSelectToken,
    handleSwitchTokens,
    nativeReview,
    recipientChainId,
    recipientNetworkSupported,
    sourceAccountAction
  } = actions
  const { reviewAfterQuoteRefresh } = readSwapPageRefs()
  const hasWalletSource = swap.isZecSource
    ? Boolean(currentAccount?.addresses[fundingSource] && currentAccount.addresses.transparent)
    : Boolean(walletOwnedSource)
  const publicNativeNearIntentsRoute = nativeNearIntentsRoute && !shieldNativeZecSwap
  const canGetQuote = nativeNearIntentsRoute
    ? hasWalletSource && nativeNearIntentsQuoteReady && !swap.isQuoting
    : hasWalletSource &&
      !crossChainPrivateSourceUnavailable &&
      liveQuoteRequest !== null &&
      liveQuoteKey === liveQuoteRequest.key &&
      quoteResult !== null &&
      !swap.isQuoting
  const currentSwapFeeError =
    swapFeeError && canGetQuote && swapFeeError.quoteHandle === quoteResult?.quoteHandle
      ? swapFeeError
      : null
  const canRetryWithLowFee = currentSwapFeeError !== null && networkFeeTier !== 'low'
  const feeLoading =
    swap.isZecSource &&
    !hasInsufficientFunds &&
    !swap.quoteError &&
    (nativeNearIntentsRoute
      ? nativeNearIntentsQuoteReady
      : liveQuoteRequest !== null &&
        liveQuoteKey === liveQuoteRequest.key &&
        quoteResult !== null) &&
    Boolean(swap.depositAddress) &&
    displayedFeeLoading
  if (crossChainSendRequested) {
    const activeQuote =
      liveQuoteRequest?.key === liveQuoteKey && quoteResult && isRheaSwapQuoteFresh(quoteResult)
        ? quoteResult
        : null
    const routeCost =
      activeQuote && liveQuoteRequest && swap.tokenIn && swap.tokenOut
        ? getCrossChainSendRouteCost({
            source: swap.tokenIn,
            destination: swap.tokenOut,
            amountInRaw: liveQuoteRequest.amount,
            estimatedOutRaw: activeQuote.estimatedOut
          })
        : undefined
    const sourceChain = storageV2Account?.networks.find(
      (chain: any) => chain.chain.id === sendSourceAssetId?.split('/')[0]
    )
    const sourceDescriptor = sourceChain ? getEnabledSwapChains([sourceChain.chain])[0] : null
    const destinationChain = storageV2Account?.networks.find(
      (chain: any) => chain.chain.id === selectedSendDestinationChainId
    )
    const selectedDestinationDescriptor = destinationChain
      ? getEnabledSwapChains([destinationChain.chain])[0]
      : undefined
    const requestedDestinationChainId = destinationChain
      ? selectedDestinationDescriptor?.apiChainId
      : null
    const sourceAsset = portfolio?.assets.find(
      (asset: any) => asset.asset.id === requestedSourceAssetId
    )
    const destinationCatalogLoading =
      Boolean(selectedSendDestination) &&
      (sendDestinationCatalog?.key !== sendDestinationCatalogKey ||
        sendDestinationCatalog.revision !== sendDestinationCatalogRevision)
    const destinationDescriptor = sendDestinationCandidates.find(
      (item: any) => item.descriptor.apiChainId === requestedDestinationChainId
    )?.descriptor
    const destinationCatalogError =
      !destinationCatalogLoading &&
      !crossChainSendDestinationReady &&
      !requestedCrossChainDestinationToken &&
      sendDestinationCatalog?.key === sendDestinationCatalogKey &&
      destinationDescriptor &&
      sendDestinationCatalog.failedChainIds.includes(destinationDescriptor.tokenListChainId)
        ? (sendDestinationCatalog.error ?? 'Could not load tokens on this network.')
        : null
    const destinationTokenMissing = Boolean(
      selectedSendDestination &&
      lockedSourceToken &&
      !crossChainSendDestinationReady &&
      !requestedCrossChainDestinationToken &&
      !swap.destinationTokensLoading &&
      !destinationCatalogLoading &&
      !destinationCatalogError
    )
    const destinationOptions = buildCrossChainSendNetworkOptions({
      source:
        sourceChain && sourceDescriptor
          ? { chain: sourceChain.chain, descriptor: sourceDescriptor }
          : null,
      candidates: sendDestinationCandidates.map(
        ({ chain, descriptor }: { chain: any; descriptor: any }) => ({
          chain: chain.chain,
          descriptor
        })
      ),
      destination:
        destinationChain && selectedDestinationDescriptor
          ? { chain: destinationChain.chain, descriptor: selectedDestinationDescriptor }
          : null,
      support: sendDestinationSupport
    })
    const localDestinations =
      crossChainSendScopeMatches && crossChainSendMode === 'public'
        ? (crossChainSend?.localDestinations ?? [])
        : []
    return (
      <CrossChainSendFormView
        shareForm={sharedSendLayout && crossChainSendMode === 'public'}
        tokenIn={crossChainDraftPending ? lockedSourceToken : swap.tokenIn}
        tokenOut={crossChainDraftPending ? requestedCrossChainDestinationToken : swap.tokenOut}
        initializing={crossChainDraftPending}
        sourceSymbolFallback={crossChainRouteDisplay?.sourceSymbol ?? sourceAsset?.metadata.symbol}
        sourceNetworkNameFallback={crossChainRouteDisplay?.sourceNetworkName}
        destinationNameFallback={
          destinationChain?.chain.displayName ?? crossChainRouteDisplay?.destinationName
        }
        destinationOptions={[
          ...destinationOptions,
          ...localDestinations
            .map((item: any) => item.option)
            .filter(
              (option: any) =>
                !destinationOptions.some((existing: any) => existing.id === option.id)
            )
        ]}
        selectedDestinationChainId={requestedDestinationChainId}
        destinationNetworksLoading={destinationCatalogLoading}
        onSelectDestination={chainId => {
          const localDestination = localDestinations.find((item: any) => item.option.id === chainId)
          if (localDestination) return localDestination.onSelect()
          if (chainId === sourceDescriptor?.apiChainId) {
            returnFromCrossChainSend('network')
            return
          }
          const destination = sendDestinationCandidates.find(
            (item: any) => item.descriptor.apiChainId === chainId
          )
          if (!destination) return
          reviewAfterQuoteRefresh.current = null
          setSwapPageState({ maxSelected: false })
          setSendDestinationSelection({
            scope: sendDestinationSelectionScope,
            chainId: destination.chain.chain.id
          })
          swap.clearTokenOutForFlow()
        }}
        amount={
          crossChainDraftPending ? (crossChainSendDraft?.amount ?? swap.amountIn) : swap.amountIn
        }
        estimatedOut={
          activeQuote && swap.tokenOut
            ? formatBaseUnitDecimalAmount(activeQuote.estimatedOut, swap.tokenOut.decimals)
            : ''
        }
        routeCost={routeCost}
        appFee={
          activeQuote?.appFeeBps && liveQuoteRequest
            ? { sourceAmountRaw: liveQuoteRequest.amount, bps: activeQuote.appFeeBps }
            : undefined
        }
        recipient={
          crossChainDraftPending
            ? (crossChainSendDraft?.recipient ?? resolvedRecipientAddress)
            : resolvedRecipientAddress
        }
        spendableBalance={displayedSpendableBalance}
        onSelectSourceAsset={() => returnFromCrossChainSend('asset')}
        isQuoting={swap.isQuoting}
        quoteError={resolveCrossChainSendQuoteError({
          nearIncognitoFundingError,
          crossChainPrivateSourceUnavailable,
          sourceAssetMissing: Boolean(
            requestedSourceAssetId &&
            !lockedSourceToken &&
            !walletSourcesLoading &&
            !swap.areTokensLoading
          ),
          destinationCatalogError,
          destinationTokenMissing,
          sourceSymbol: lockedSourceToken?.symbol ?? '',
          destinationNetworkName: destinationChain?.chain.displayName ?? 'this network',
          quoteError: swap.quoteError
        })}
        recipientError={
          recipientError ??
          (swap.tokenOut && resolvedRecipientAddress && !crossChainSendRecipientReady
            ? 'Enter a valid address on the destination network.'
            : null)
        }
        catalogError={swap.catalogError && !lockedSourceToken && !swap.tokenIn}
        sourceAssetsLoading={swap.areTokensLoading && swap.sourceTokens.length === 0}
        destinationAssetsLoading={
          swap.destinationTokensLoading && swap.destinationTokens.length === 0
        }
        hasInsufficientFunds={hasInsufficientFunds}
        maxDisabled={
          !resolvedRecipientAddress || !walletOwnedSource || safeBig(maximumButtonAmount).lte(0)
        }
        maxDisabledReason={
          walletOwnedSource && BigInt(walletOwnedSource.asset.balance.availableRaw) === 0n
            ? 'No available balance'
            : !resolvedRecipientAddress
              ? 'Enter a destination address to use Max'
              : 'Max is unavailable for this route'
        }
        canGetQuote={canGetQuote}
        actionLoading={isPreparingReview || feeLoading}
        providerName={activeQuote?.router}
        routerName={activeQuote?.routerName}
        onAmountChange={value => {
          reviewAfterQuoteRefresh.current = null
          setSwapPageState({ maxSelected: false })
          swap.updateAmountIn(value)
        }}
        onMaxClick={walletOwnedSource ? applyMaximum : undefined}
        onRecipientChange={handleRecipientAddressChange}
        onSelectRecipient={recipientChainId ? handleSelectRecipient : undefined}
        onRetryCatalog={() => {
          if (accountNetworksError) void refreshAccountNetworks()
          setSendDestinationCatalogRevision((value: number) => value + 1)
          swap.retryTokenCatalog()
        }}
        onRetryQuote={
          destinationCatalogError
            ? () => setSendDestinationCatalogRevision((value: number) => value + 1)
            : requestedSourceAssetId &&
                !lockedSourceToken &&
                !walletSourcesLoading &&
                !swap.areTokensLoading
              ? () => swap.retryTokenCatalog()
              : swap.quoteError && quoteRetryable && (liveQuoteRequest || nativeNearIntentsRequest)
                ? () => {
                    reviewAfterQuoteRefresh.current = null
                    expiredPrepareRetryKey.current = null
                    swap.setQuoteError(null)
                    swap.setIsQuoting(true)
                    setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
                  }
                : undefined
        }
        onReview={() => void reviewLiveQuote()}
      />
    )
  }
  const providerQuote = liveQuoteRequest?.key === liveQuoteKey ? quoteResult : null
  return (
    <SwapInputView
      tokenIn={sharedSourceMatches ? swap.tokenIn : null}
      tokenOut={
        sharedDestinationMatches && !awaitingNativeDestinationRestore ? swap.tokenOut : null
      }
      tokenInAssetId={displaySharedPair?.tokenInId ?? undefined}
      tokenOutAssetId={displaySharedPair?.tokenOutId ?? undefined}
      tokenInSymbol={
        displaySharedPair?.tokenInSymbol ??
        findSavedSwapToken(swap.sourceTokens, displaySharedPair?.tokenInId)?.symbol
      }
      tokenOutSymbol={
        displaySharedPair?.tokenOutSymbol ??
        findSavedSwapToken(pairSameChainDestinations, displaySharedPair?.tokenOutId)?.symbol ??
        findSavedSwapToken(pairCrossChainDestinations, displaySharedPair?.tokenOutId)?.symbol
      }
      isZecSource={swap.isZecSource}
      isZecDestination={isZecDestination && !shieldNativeZecSwap}
      requiresRecipientAddress={requiresRecipientAddress}
      canSwitchTokens={canSwitchTokens}
      reverseUnavailableReason={reverseUnavailableReason}
      switchingTokens={swap.isSwitchingTokens}
      amountIn={swap.amountIn}
      estimatedOut={unsupportedPrivateDestination ? '' : swap.displayOut}
      isEstimatedOut={swap.isEstimatedOut}
      fromFiat={swap.fromFiat}
      toFiat={unsupportedPrivateDestination ? '' : swap.toFiat}
      rate={unsupportedPrivateDestination ? '' : swap.rate}
      providerName={
        nativeNearIntentsRoute
          ? nativeNearIntentsQuoteReady
            ? publicNativeNearIntentsRoute
              ? 'nearintents'
              : 'near-confidential'
            : undefined
          : providerQuote?.router
      }
      providerAlternatives={
        ordinarySwapRequested && !nativeNearIntentsRoute ? providerQuote?.alternatives : undefined
      }
      routerName={
        nativeNearIntentsRoute
          ? publicNativeNearIntentsRoute
            ? 'NEAR Intents'
            : undefined
          : providerQuote?.routerName
      }
      providerSelectedAmountRaw={
        nativeNearIntentsRoute
          ? nativeNearIntentsQuote?.review.expectedOutputRaw
          : quoteResult?.estimatedOut
      }
      showProviderCard={ordinarySwapRequested}
      providerIsBestPrice={Boolean(
        ordinarySwapRequested &&
        (publicNativeNearIntentsRoute
          ? nativeNearIntentsQuoteReady
          : quoteResult &&
            isRheaSwapQuoteFresh(quoteResult) &&
            (quoteResult.alternatives ?? []).every(
              (route: any) => BigInt(quoteResult.estimatedOut) >= BigInt(route.estimatedOut)
            ))
      )}
      onSelectProviderRoute={handleSelectProviderRoute}
      onRefreshQuote={
        nativeNearIntentsRoute
          ? () => setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
          : handleRefreshProviderRoutes
      }
      hideAccountDetails={ordinarySwapRequested}
      sourceZcashFundingSource={fundingSource}
      addressType={zecDestinationType}
      destinationIsConfidential={shieldNativeZecSwap && swap.isZecSource}
      destinationAddress={resolvedRecipientAddress}
      spendableBalance={displayedSpendableBalance}
      destinationTokenBalance={destinationTokenBalance}
      destinationBalanceLoading={walletSourcesLoading}
      availableBalance={zcashFundingBalance.available}
      pendingBalance={zcashFundingBalance.pending}
      recipientError={recipientError}
      slippage={swap.slippage}
      networkFee={networkFee}
      quoteFee={
        swap.tokenIn && nativeReview?.appFeeBps ? (
          <QuoteFeeAmount
            sourceAmountRaw={nativeReview.amountZats}
            decimals={swap.tokenIn.decimals}
            symbol={swap.tokenIn.symbol}
            bps={nativeReview.appFeeBps}
          />
        ) : swap.tokenIn &&
          liveQuoteRequest &&
          liveQuoteKey === liveQuoteRequest.key &&
          quoteResult?.appFeeBps &&
          isRheaSwapQuoteFresh(quoteResult) ? (
          <QuoteFeeAmount
            sourceAmountRaw={liveQuoteRequest.amount}
            decimals={swap.tokenIn.decimals}
            symbol={swap.tokenIn.symbol}
            bps={quoteResult.appFeeBps}
          />
        ) : undefined
      }
      isQuoting={swap.isQuoting}
      quoteError={resolveSwapInputQuoteError({
        nearKeyUnsupported,
        executionSourceMode,
        nearIncognitoFundingError,
        hasActiveSharedPair: Boolean(activeSharedPair),
        amountIn: swap.amountIn,
        selectionReady: swap.selectionReady,
        catalogError: swap.catalogError,
        tokensLoading: swap.areTokensLoading,
        walletSourcesLoading,
        shieldNativeZecSwap,
        nativeNearIntentsCatalogSettled,
        destinationTokensLoading: swap.destinationTokensLoading,
        hasTokenIn: Boolean(swap.tokenIn),
        hasTokenOut: Boolean(swap.tokenOut),
        unsupportedPrivateDestination,
        sharedPairMatches,
        shieldSwapSelected,
        accountNetworksLoading,
        shieldRouteAvailable: shieldNativeZecSwap
          ? nativeZecConfidentialAvailable
          : confidentialShieldAvailable,
        nativeZecShieldAvailable,
        crossChainPrivateSourceUnavailable,
        ordinarySwapRequested,
        hasResolvedRecipient: Boolean(resolvedRecipientAddress),
        recipientNetworkSupported,
        privateSwapRequested,
        destinationMode,
        privateDestinationSupportedOnMain: Boolean(
          swap.tokenOut && supportsPrivateDestination(swap.tokenOut, 'main')
        ),
        crossChainSendRequested,
        crossChainSendRecipientReady,
        isPrivateFunding,
        hasPrivateFundingDestinationToken: Boolean(privateFundingDestinationToken),
        nativeDestinationMissing: Boolean(
          shieldNativeZecSwap &&
          swap.tokenOut &&
          !walletSourcesLoading &&
          nativeNearIntentsCatalogSettled &&
          !awaitingNativeDestinationRestore &&
          (nativeConfidentialDestinationTokens.length === 0 ||
            initializedNativeDestinationScope.current === swapPreferenceScope) &&
          !resolveNativeZecNearIntentsDestination(
            swap.tokenOut,
            portfolio,
            currentNetwork,
            nativeNearIntentsManagedAssets,
            nativeNearIntentsCatalog,
            nativeConfidentialDestinations
          )
        ),
        hasFreshFundingQuote: Boolean(quoteResult),
        privateFundingMinimumRaw,
        quoteMinAmountOut: quoteResult?.minAmountOut ?? null,
        tokenOutSymbol: swap.tokenOut?.symbol ?? null,
        reverseError,
        feeError: currentSwapFeeError?.message ?? null,
        quoteError: swap.quoteError
      })}
      onEnableReceiveNetwork={
        ordinarySwapRequested &&
        !shieldNativeZecSwap &&
        swap.tokenOut &&
        recipientChainId &&
        recipientNetworkSupported &&
        currentWallet?.keySource === 'software' &&
        !storageV2Account?.networks.some((network: any) => network.chain.id === recipientChainId) &&
        effectiveWalletId &&
        effectiveAccountId
          ? () =>
              navigate(
                `/account-networks?${new URLSearchParams({
                  walletId: effectiveWalletId,
                  accountId: effectiveAccountId
                })}`
              )
          : undefined
      }
      maxDisabled={safeBig(maximumButtonAmount).lte(0)}
      maxDisabledReason={
        safeBig(maximumButtonAmount).lte(0)
          ? 'No available balance'
          : ordinarySwapRequested && !shieldNativeZecSwap && !resolvedRecipientAddress
            ? 'Receive account unavailable'
            : !shieldNativeZecSwap && !resolvedRecipientAddress
              ? 'Enter a destination address to use Max'
              : 'Max is unavailable for this route'
      }
      catalogError={swap.catalogError && !swap.tokenIn}
      sourceAssetsLoading={swap.areTokensLoading && swap.sourceTokens.length === 0}
      destinationAssetsLoading={
        shieldNativeZecSwap && swap.isZecSource
          ? awaitingNativeDestinationRestore || nativeNearIntentsCatalog.length === 0
          : crossChainSendRequested
            ? swap.destinationTokensLoading && swap.destinationTokens.length === 0
            : swap.destinationTokensLoading && swap.destinationTokens.length === 0
      }
      canGetQuote={
        canGetQuote &&
        !(
          isPrivateFunding &&
          quoteResult &&
          privateFundingMinimumRaw &&
          /^\d+$/.test(privateFundingMinimumRaw) &&
          BigInt(quoteResult.minAmountOut) < BigInt(privateFundingMinimumRaw)
        )
      }
      actionStatus={zcashSyncActionStatus}
      hasInsufficientFunds={hasInsufficientFunds}
      insufficientMessage={zcashAmountErrorCopy}
      walletManagedRefundAddress={resolvedRefundAddress || undefined}
      feeIsApproximate={feeIsApproximate}
      sourceAddress={
        swap.isZecSource
          ? currentAccount?.addresses[fundingSource]
          : walletOwnedSource?.refundAddress
      }
      sourceBadge={
        privateSwapRequested
          ? 'Incognito'
          : isPrivateFunding
            ? 'Public'
            : !swap.isZecSource
              ? executionSourceMode === 'private'
                ? 'Incognito'
                : 'Public'
              : fundingSource === 'transparent'
                ? 'Transparent'
                : 'Shield'
      }
      onAmountInChange={value => {
        reviewAfterQuoteRefresh.current = null
        setSwapPageState({ maxSelected: false })
        swap.updateAmountIn(value)
      }}
      focusAmountOnMount={ordinarySwapRequested}
      amountFocusToken={
        ordinarySwapRequested && amountFocusToken > 0 ? amountFocusToken : undefined
      }
      onMaxClick={swap.isZecSource || walletOwnedSource ? applyMaximum : undefined}
      onRecipientAddressChange={handleRecipientAddressChange}
      onSelectRecipientFromWallet={recipientChainId ? handleSelectRecipient : undefined}
      onSelectToken={type => {
        if (
          privateTransferRequested ||
          (type === 'out' && isPrivateFunding) ||
          (type === 'in' && crossChainSendRequested)
        )
          return
        void handleSelectToken(type)
      }}
      onSwitchTokens={handleSwitchTokens}
      onRetryTokenCatalog={() => {
        if (accountNetworksError) void refreshAccountNetworks()
        swap.retryTokenCatalog()
      }}
      onRetryQuote={
        reverseError
          ? handleSwitchTokens
          : canRetryWithLowFee
            ? () => {
                setSwapPageState({ networkFeeTier: 'low' })
                void reviewLiveQuote('low').catch(() => {})
              }
            : swap.quoteError && quoteRetryable && (liveQuoteRequest || nativeNearIntentsRequest)
              ? () => {
                  reviewAfterQuoteRefresh.current = null
                  expiredPrepareRetryKey.current = null
                  swap.setQuoteError(null)
                  swap.setIsQuoting(true)
                  setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
                }
              : undefined
      }
      retryQuoteLabel={canRetryWithLowFee && !reverseError ? 'Try Low fee' : undefined}
      onGetQuote={() => {
        void reviewLiveQuote()
      }}
      sourceAccountAction={sourceAccountAction}
      destinationBadge={
        shieldNativeZecSwap && swap.isZecSource
          ? 'Confidential'
          : isPrivateFunding
            ? 'Incognito'
            : !requiresRecipientAddress && walletDestinationTarget?.kind === 'evm'
              ? destinationMode === 'private'
                ? 'Incognito'
                : 'Public'
              : isZecDestination && !requiresRecipientAddress
                ? zecDestinationType === 'shielded'
                  ? 'Shield'
                  : 'Transparent'
                : undefined
      }
      destinationAssetLocked={isPrivateFunding || privateTransferRequested}
      sourceAssetLocked={privateTransferRequested || crossChainSendRequested}
      hideSwitchAssets={isPrivateFunding || privateTransferRequested || crossChainSendRequested}
      hideReceiveAddress={isPrivateFunding || ordinarySwapRequested}
      onSelectDestinationAccount={
        !ordinarySwapRequested && privateSwapRequested && walletDestinationTarget?.kind === 'evm'
          ? () => setDestinationSelectorOpen(true)
          : undefined
      }
      actionLabel={resolveSwapInputActionLabel({
        isPrivateFunding,
        privateFundingRequestId,
        privateTransferRequested,
        crossChainSendRequested
      })}
      actionLoading={isPrivateFundingSubmitting || isPreparingReview || feeLoading}
    />
  )
}
