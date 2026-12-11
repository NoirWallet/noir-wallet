import type { SwapSessionBindings } from '../types'
import {
  publishSwapPageFields,
  readSwapPageRefs,
  readSwapPageState,
  setSwapPageState
} from '../swap-page-store'
import { useMemo, useEffect, useRef, useCallback } from 'react'
import { calculatePrivateFundingSourceAmount } from '@/core/transactions/private-funding'
import {
  resolveRheaSwapDestinationIdentity,
  quoteDepositTransferClient,
  resolveWalletQuoteReceiveTarget
} from '@/popup/pages/swap/model/quote-deposit-transfer-client'
import { findCatalogPrice } from '@/services/market/catalog-price-identity'
import { parseDisplayUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useFeeEstimate } from '../../../hooks/useFeeEstimate'
import { staticFeeFallbackZats } from '@/core/zcash/fee-policy'
import { ZEC_DECIMALS } from '@/config/wallet'
import {
  resolveZcashFundingAvailability,
  resolvePortfolioTransferAvailability
} from '@/popup/services/transfer-availability'
import { resolveTransferMaximum } from '@/popup/services/transfer-maximum'
import { findAssetPrice } from '@/core/prices'
import { safeBig } from '@/lib/big'
import { resolveSelectedSwapMaximum } from '@/popup/pages/swap/model/maximum'
import { selectSwapFeeEstimate } from '@/lib/swap-fee'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { getFundingAmountError, getFundingAmountErrorCopy } from '@/core/wallet/funding-balance'
import {
  isSwapSourceAmountInsufficient,
  isPreparedSwapFeeUnaffordable,
  buildLiveSwapQuoteRequest
} from '@/popup/pages/swap/model/page-model'
import { isZecToken } from '../utils/helper'
import {
  resolveSwapAnalyticsContext,
  projectSwapCollector
} from '@/popup/pages/swap/model/event-model'
import { PAGE_IDS, type TrackOptions } from '@/lib/analytics'

export function useSwapLiveQuote(__input: SwapSessionBindings) {
  const {
    storageV2Account,
    privateFundingSuggestedOutputRaw,
    privateFundingDestinationToken,
    cachedAssetPrices,
    initializedPrivateFundingAmountScope,
    walletOwnedSource,
    feeSyncScope,
    storeBalance,
    zcashFundingBalance,
    walletZecPrice,
    privateWalletOwnedSource,
    quoteMode,
    resolvedRefundAddress,
    quotePurpose,
    privateSwapRequested,
    isZecDestination,
    destinationPrivateExecutionAddress,
    confidentialShieldSwapActive,
    sharedPairMatches,
    walletActionMode,
    destinationWalletActionMode,
    legacyShieldSwapRequested,
    crossChainSendSourceReady,
    crossChainSendDestinationReady,
    crossChainSendRecipientReady,
    crossChainPrivateSourceUnavailable,
    crossChainWithdrawRequested,
    crossChainWithdrawRoute,
    lockedAssetFlowReady,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipientReady,
    publicPrivacySendFundingReady,
    unsupportedPrivateDestination,
    recipientError,
    walletSourcesLoading,
    approvalToRestore,
    restoredApprovalId,
    currentAccount,
    receiveTargets,
    privateExecutionAddresses,
    restoredRecipientAssetId,
    setSourceMode,
    setDestinationModeSelection,
    setDestinationMode,
    setUseCustomRecipient,
    setZecRecipientSelection,
    setSubmittedApproval,
    zecDestinationType
  } = __input
  const page = readSwapPageState()
  // Published earlier in this render. The snapshot itself stays untyped.
  const swap = page.swap as SwapSessionBindings['swap']
  const feeTier = page.feeTier as SwapSessionBindings['feeTier']
  const {
    crossChainSendRequested,
    currentNetwork,
    destinationMode,
    effectiveAccountId,
    effectiveWalletId,
    executionSourceMode,
    fundingSource,
    isPrivateFunding,
    isTransferAnalyticsFlow,
    lockedAssetFlowRequested,
    mainWalletOwnedSource,
    maxSelected,
    ordinarySwapRequested,
    portfolio,
    preparedQuoteTransfer,
    privateFundingRequestId,
    publicPrivacySendRequested,
    quoteResult,
    requiresRecipientAddress,
    resolvedRecipientAddress,
    shieldNativeZecSwap,
    viewStep,
    walletSourcesScope
  } = page
  const { pendingQuoteTransfer, preparingReview, quoteRequestSequence, reviewAfterQuoteRefresh } =
    readSwapPageRefs()
  const privateFundingSuggestedAmount = useMemo(() => {
    if (
      !privateFundingRequestId ||
      !privateFundingSuggestedOutputRaw ||
      !swap.tokenIn ||
      !privateFundingDestinationToken
    ) {
      return null
    }

    return calculatePrivateFundingSourceAmount({
      suggestedOutputRaw: privateFundingSuggestedOutputRaw,
      source: {
        assetId: resolveRheaSwapDestinationIdentity(swap.tokenIn, portfolio).assetId,
        decimals: swap.tokenIn.decimals,
        price: Number(
          findCatalogPrice(cachedAssetPrices, swap.tokenIn, currentNetwork)?.priceUsd ?? 0
        )
      },
      destination: {
        assetId: resolveRheaSwapDestinationIdentity(privateFundingDestinationToken, portfolio)
          .assetId,
        decimals: privateFundingDestinationToken.decimals,
        price: Number(
          findCatalogPrice(cachedAssetPrices, privateFundingDestinationToken, currentNetwork)
            ?.priceUsd ?? 0
        )
      }
    })
  }, [
    cachedAssetPrices,
    currentNetwork,
    portfolio,
    privateFundingDestinationToken,
    privateFundingRequestId,
    privateFundingSuggestedOutputRaw,
    swap.tokenIn
  ])

  useEffect(() => {
    if (!privateFundingSuggestedAmount || !swap.tokenIn) return
    const amountScope = [
      walletSourcesScope,
      privateFundingRequestId,
      swap.tokenIn.rheaChainId,
      swap.tokenIn.rheaAddress,
      privateFundingSuggestedOutputRaw
    ].join(':')
    if (initializedPrivateFundingAmountScope.current === amountScope) return
    initializedPrivateFundingAmountScope.current = amountScope
    setSwapPageState({ maxSelected: false })
    swap.updateAmountIn(privateFundingSuggestedAmount)
  }, [
    privateFundingRequestId,
    privateFundingSuggestedAmount,
    privateFundingSuggestedOutputRaw,
    swap.tokenIn,
    swap.updateAmountIn,
    walletSourcesScope
  ])

  useEffect(
    () => () => {
      quoteRequestSequence.current += 1
      const prepared = pendingQuoteTransfer.current
      pendingQuoteTransfer.current = null
      if (prepared) void quoteDepositTransferClient.reject(prepared).catch(() => {})
    },
    []
  )

  const walletAmountRaw = useMemo(() => {
    if (!walletOwnedSource || !swap.amountIn) return null
    try {
      return parseDisplayUnitAmount(swap.amountIn, walletOwnedSource.asset.metadata.decimals)
    } catch {
      return null
    }
  }, [walletOwnedSource, swap.amountIn])

  const feeEstimate = useFeeEstimate({
    type: 'send',
    to: swap.depositAddress,
    amount: swap.amountIn,
    fundingSource,
    feeTier,
    enabled: swap.isZecSource && !!swap.depositAddress,
    scopeKey: feeSyncScope
  })
  const displayedFeeByTier = feeEstimate.feeByTier
  const displayedFeeLoadingByTier = feeEstimate.loadingByTier
  const displayedFeeLoading = feeEstimate.loading
  const standardFeeZats = feeEstimate.feeByTier.standard ?? staticFeeFallbackZats('standard')
  const selectedFeeZats = feeEstimate.feeByTier[feeTier] ?? staticFeeFallbackZats(feeTier)
  const estimatedFeeZec = formatBaseUnitDecimalAmount(String(selectedFeeZats), ZEC_DECIMALS)
  const feeIsApproximate =
    swap.isZecSource &&
    !displayedFeeLoading &&
    displayedFeeByTier.standard === null &&
    displayedFeeByTier.fast === null
  const zcashAvailability = resolveZcashFundingAvailability({
    balance: swap.isZecSource ? storeBalance : null,
    fundingSource,
    selectedFeeZats,
    standardFeeZats
  })
  const nativeMaximum = swap.isZecSource
    ? formatBaseUnitDecimalAmount(
        resolveTransferMaximum({
          mode: 'reserve',
          family: 'zcash',
          availableRaw: parseDisplayUnitAmount(zcashFundingBalance.available, ZEC_DECIMALS),
          decimals: ZEC_DECIMALS,
          priceUsd: walletZecPrice
        }),
        ZEC_DECIMALS
      )
    : walletOwnedSource
      ? formatBaseUnitDecimalAmount(
          resolveTransferMaximum({
            mode: 'reserve',
            family: walletOwnedSource.family,
            chainId: walletOwnedSource.chain.chain.id,
            availableRaw: walletOwnedSource.asset.balance.availableRaw,
            decimals: walletOwnedSource.asset.metadata.decimals,
            payFeeFromAsset: walletOwnedSource.asset.asset.kind === 'native',
            priceUsd: findAssetPrice(cachedAssetPrices, walletOwnedSource.asset.asset.id)?.priceUsd
          }),
          walletOwnedSource.asset.metadata.decimals
        )
      : null
  const walletAvailability = walletOwnedSource
    ? resolvePortfolioTransferAvailability({
        balanceRaw: walletOwnedSource.asset.balance.availableRaw,
        decimals: walletOwnedSource.asset.metadata.decimals,
        isNative: walletOwnedSource.asset.asset.kind === 'native',
        maximumRaw: null
      })
    : null
  const walletSpendableBalance = walletAvailability?.display ?? '0'
  const maximumButtonAmount = nativeMaximum ?? walletSpendableBalance
  const applyMaximum = () => {
    const maximum = maximumButtonAmount
    if (safeBig(maximum).lte(0)) return
    setSwapPageState({ maxSelected: true })
    const amount = resolveSelectedSwapMaximum({
      selected: true,
      currentAmount: swap.amountIn,
      maximumAmount: maximum
    })
    if (amount !== null) {
      reviewAfterQuoteRefresh.current = null
      swap.updateAmountIn(amount)
    }
  }
  const mainWalletSpendableBalance = mainWalletOwnedSource
    ? resolvePortfolioTransferAvailability({
        balanceRaw: mainWalletOwnedSource.asset.balance.availableRaw,
        decimals: mainWalletOwnedSource.asset.metadata.decimals,
        isNative: mainWalletOwnedSource.asset.asset.kind === 'native',
        maximumRaw: null
      }).display
    : undefined
  const privateWalletSpendableBalance = privateWalletOwnedSource
    ? resolvePortfolioTransferAvailability({
        balanceRaw: privateWalletOwnedSource.asset.balance.availableRaw,
        decimals: privateWalletOwnedSource.asset.metadata.decimals,
        isNative: privateWalletOwnedSource.asset.asset.kind === 'native',
        maximumRaw: null
      }).display
    : undefined
  const spendableBalance = swap.isZecSource
    ? zcashAvailability.amount
    : (walletAvailability?.display ?? '—')
  useEffect(() => {
    if (
      nativeMaximum === null ||
      viewStep !== 'input' ||
      preparingReview.current ||
      reviewAfterQuoteRefresh.current !== null
    )
      return
    const amount = resolveSelectedSwapMaximum({
      selected: maxSelected,
      currentAmount: swap.amountIn,
      maximumAmount: nativeMaximum
    })
    if (amount !== null) swap.updateAmountIn(amount)
  }, [maxSelected, viewStep, nativeMaximum, swap.amountIn, swap.updateAmountIn])
  const selectedFee = selectSwapFeeEstimate(swap.amountIn, false, null, feeEstimate, feeEstimate)
  const networkFee =
    selectedFee.feeZats === null
      ? estimatedFeeZec
      : formatBaseUnitDecimalAmount(String(selectedFee.feeZats), ZEC_DECIMALS)
  const feeSelectionKey = JSON.stringify([
    swap.amountIn,
    swap.depositAddress,
    feeTier,
    fundingSource,
    walletSourcesScope,
    useSettingsStore.getState().rpcEndpointPreferences.zcash,
    getChainEndpointRuntimeKey(useSettingsStore.getState().chainEndpointSettings),
    quoteResult?.quoteHandle
  ])
  const latestFee = useRef({ ...selectedFee, feeSelectionKey })
  latestFee.current = { ...selectedFee, feeSelectionKey }

  const zcashAmountError = swap.isZecSource
    ? getFundingAmountError(swap.amountIn, zcashFundingBalance, zcashAvailability.amount)
    : null
  const zcashAmountErrorCopy = getFundingAmountErrorCopy(zcashAmountError)
  const hasInsufficientFunds = swap.isZecSource
    ? zcashAmountError !== null
    : isSwapSourceAmountInsufficient({
        isZecSource: swap.isZecSource,
        amount: swap.amountIn,
        amountRaw: walletAmountRaw,
        sourceAvailableRaw: walletOwnedSource?.asset.balance.availableRaw ?? null,
        sourceSelected: !!swap.tokenIn,
        zcashAvailable: zcashAvailability.amount
      })
  const hasInvalidWalletAmount =
    !!walletOwnedSource &&
    !!swap.amountIn &&
    safeBig(swap.amountIn).gt(0) &&
    walletAmountRaw === null
  const preparedFeeUnaffordable = isPreparedSwapFeeUnaffordable(preparedQuoteTransfer)
  const reviewBalanceSymbol =
    !hasInsufficientFunds && preparedFeeUnaffordable && preparedQuoteTransfer?.family === 'evm'
      ? preparedQuoteTransfer.source.networkFeeAsset.metadata.symbol
      : swap.tokenIn?.symbol
  const liveQuoteRequest = useMemo(() => {
    if (shieldNativeZecSwap) return null
    const candidate = buildLiveSwapQuoteRequest({
      tokenIn: swap.tokenIn,
      tokenOut: swap.tokenOut,
      amountIn: swap.amountIn,
      slippage: swap.slippage,
      quoteMode,
      refundAddress: resolvedRefundAddress,
      recipientAddress: resolvedRecipientAddress,
      ...((quotePurpose === 'wallet-swap' || quotePurpose === 'private-swap') && swap.isZecSource
        ? { zcashFundingSource: fundingSource }
        : {}),
      ...(privateSwapRequested && destinationMode === 'private' && !isZecDestination
        ? { privateRecipientAddress: destinationPrivateExecutionAddress ?? '' }
        : {}),
      confidentiality:
        isPrivateFunding ||
        publicPrivacySendRequested ||
        (!privateSwapRequested &&
          (executionSourceMode === 'private' ||
            (!requiresRecipientAddress && destinationMode === 'private')))
          ? 'basic'
          : undefined,
      blocked: false
    })
    const blocked =
      confidentialShieldSwapActive ||
      !sharedPairMatches ||
      !swap.selectionReady ||
      walletActionMode.loading ||
      destinationWalletActionMode.loading ||
      legacyShieldSwapRequested ||
      (privateSwapRequested && executionSourceMode !== 'private') ||
      (crossChainSendRequested &&
        (currentNetwork !== 'mainnet' ||
          !crossChainSendSourceReady ||
          !crossChainSendDestinationReady ||
          !crossChainSendRecipientReady ||
          crossChainPrivateSourceUnavailable)) ||
      (crossChainWithdrawRequested &&
        (!crossChainWithdrawRoute || executionSourceMode !== 'private' || !walletOwnedSource)) ||
      (lockedAssetFlowRequested && !lockedAssetFlowReady) ||
      !publicPrivacySendRouteReady ||
      !publicPrivacySendRecipientReady ||
      !publicPrivacySendFundingReady ||
      unsupportedPrivateDestination ||
      swap.tokenIn?.isDisplaySeed === true ||
      swap.tokenOut?.isDisplaySeed === true ||
      (isPrivateFunding && !privateFundingDestinationToken) ||
      recipientError !== null ||
      hasInvalidWalletAmount ||
      (!swap.isZecSource && walletSourcesLoading)
    return blocked ? null : candidate
  }, [
    swap.tokenIn?.assetId,
    swap.tokenIn?.decimals,
    swap.tokenOut?.assetId,
    swap.amountIn,
    swap.slippage,
    quoteMode,
    legacyShieldSwapRequested,
    shieldNativeZecSwap,
    confidentialShieldSwapActive,
    sharedPairMatches,
    swap.selectionReady,
    swap.isZecSource,
    resolvedRefundAddress,
    fundingSource,
    resolvedRecipientAddress,
    executionSourceMode,
    destinationMode,
    unsupportedPrivateDestination,
    swap.tokenIn?.isDisplaySeed,
    swap.tokenOut?.isDisplaySeed,
    requiresRecipientAddress,
    walletActionMode.loading,
    destinationWalletActionMode.loading,
    hasInvalidWalletAmount,
    maxSelected,
    viewStep,
    walletSourcesLoading,
    isPrivateFunding,
    publicPrivacySendRequested,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipientReady,
    publicPrivacySendFundingReady,
    privateFundingDestinationToken,
    lockedAssetFlowRequested,
    lockedAssetFlowReady,
    crossChainSendRequested,
    currentNetwork,
    crossChainSendSourceReady,
    crossChainSendDestinationReady,
    crossChainSendRecipientReady,
    crossChainPrivateSourceUnavailable,
    crossChainWithdrawRequested,
    crossChainWithdrawRoute,
    walletOwnedSource,
    quotePurpose,
    recipientError
  ])

  useEffect(() => {
    if (!approvalToRestore || restoredApprovalId.current === approvalToRestore.record.transactionId)
      return
    const { record, graph } = approvalToRestore
    if (
      record.network !== currentNetwork ||
      record.walletId !== effectiveWalletId ||
      record.accountId !== effectiveAccountId
    )
      return
    if (swap.areTokensLoading || swap.destinationTokensLoading) return
    const hasSource = swap.sourceTokens.some(token => token.assetId === record.sourceAssetId)
    const hasDestination = swap.destinationTokens.some(
      token => token.assetId === record.destinationAssetId
    )
    if (!hasSource || !hasDestination) {
      swap.setQuoteError('Swap assets are no longer available. Start a new Swap.')
      return
    }
    const destination = swap.destinationTokens.find(
      token => token.assetId === record.destinationAssetId
    )
    if (ordinarySwapRequested && destination) {
      const target = isZecToken(destination)
        ? currentAccount?.addresses[record.sourceMode === 'private' ? 'shielded' : 'transparent']
        : portfolio
          ? resolveWalletQuoteReceiveTarget(destination, portfolio, receiveTargets)
          : null
      const expectedAddress =
        typeof target === 'string'
          ? target
          : record.sourceMode === 'private' && (target?.kind === 'evm' || target?.kind === 'near')
            ? privateExecutionAddresses.get(target.chain.id)
            : target?.address
      if (
        record.customRecipient ||
        !expectedAddress ||
        record.recipientAddress.toLowerCase() !== expectedAddress.toLowerCase()
      ) {
        swap.setQuoteError('Swap destination changed. Start a new Swap.')
        return
      }
    }
    if (
      !swap.restoreSelection({
        sourceAssetId: record.sourceAssetId,
        destinationAssetId: record.destinationAssetId,
        amountIn: record.amountIn,
        recipientAddress: ordinarySwapRequested ? '' : record.recipientAddress
      })
    ) {
      swap.setQuoteError('Swap changed while restoring. Start a new Swap.')
      return
    }
    restoredRecipientAssetId.current = record.destinationAssetId
    setSourceMode(record.sourceMode)
    if (
      !ordinarySwapRequested &&
      record.sourceMode === 'private' &&
      record.purpose !== 'public-private-send'
    ) {
      if (walletSourcesScope)
        setDestinationModeSelection({ scope: walletSourcesScope, mode: record.destinationMode })
    } else if (!ordinarySwapRequested) {
      setDestinationMode(record.destinationMode)
    }
    setUseCustomRecipient(ordinarySwapRequested ? false : record.customRecipient)
    if (destination && isZecToken(destination) && !ordinarySwapRequested)
      setZecRecipientSelection({ scope: walletSourcesScope, address: record.recipientAddress })
    restoredApprovalId.current = record.transactionId
    setSubmittedApproval({
      graph,
      token: record.token,
      spender: record.spender,
      amountRaw: record.amountRaw,
      owner: record.owner,
      executionMode: record.sourceMode
    })
    setSwapPageState({ viewStep: 'approval-pending' })
  }, [
    approvalToRestore,
    currentNetwork,
    currentAccount?.addresses.shielded,
    currentAccount?.addresses.transparent,
    effectiveWalletId,
    effectiveAccountId,
    portfolio,
    receiveTargets,
    storageV2Account?.networks,
    ordinarySwapRequested,
    swap.areTokensLoading,
    swap.destinationTokensLoading,
    swap.sourceTokens,
    swap.destinationTokens,
    swap.restoreSelection,
    swap.setQuoteError,
    setSourceMode,
    setDestinationMode,
    walletSourcesScope
  ])

  const swapEventBase = useCallback((): TrackOptions => {
    const sourcePrice = swap.tokenIn
      ? findCatalogPrice(cachedAssetPrices, swap.tokenIn, currentNetwork)
      : null
    const context = resolveSwapAnalyticsContext({
      sourceFamily: walletOwnedSource?.family,
      sourceBlockchain: swap.tokenIn?.blockchain,
      destinationBlockchain: swap.tokenOut?.blockchain,
      sourceChainId: swap.tokenIn?.rheaChainId,
      destinationChainId: swap.tokenOut?.rheaChainId,
      isTransfer: isTransferAnalyticsFlow,
      executionSourceMode
    })
    return {
      pageId: PAGE_IDS.SWAP,
      chain: context.chain,
      inputSymbol: swap.tokenIn?.symbol,
      outputSymbol: swap.tokenOut?.symbol,
      collector: projectSwapCollector({
        amountIn: swap.amountIn,
        sourcePrice: sourcePrice ? Number(sourcePrice.priceUsd) : undefined,
        sourcePriceUpdatedAt: sourcePrice
          ? new Date(sourcePrice.sourceUpdatedAt).toISOString()
          : undefined,
        now: Date.now(),
        purpose: quotePurpose,
        confidentiality: liveQuoteRequest?.confidentiality,
        isTransfer: isTransferAnalyticsFlow,
        isZecSource: swap.isZecSource,
        isZecDestination,
        fundingSource,
        zecDestinationType,
        executionSourceMode,
        destinationMode,
        hasExternalRecipient: requiresRecipientAddress && !crossChainWithdrawRequested
      }),
      extra: {
        direction: context.direction,
        ...(context.chain ? { sourceFamily: context.chain } : {}),
        ...(context.fundingSource ? { funding_source: context.fundingSource } : {})
      }
    }
  }, [
    swap,
    cachedAssetPrices,
    currentNetwork,
    walletOwnedSource?.family,
    isTransferAnalyticsFlow,
    executionSourceMode,
    fundingSource,
    isZecDestination,
    zecDestinationType,
    destinationMode,
    quotePurpose,
    liveQuoteRequest?.confidentiality,
    requiresRecipientAddress,
    crossChainWithdrawRequested
  ])

  publishSwapPageFields({ hasInsufficientFunds, liveQuoteRequest, swapEventBase }, [
    'hasInsufficientFunds',
    'liveQuoteRequest',
    'swapEventBase'
  ])

  return {
    feeEstimate,
    displayedFeeByTier,
    displayedFeeLoadingByTier,
    displayedFeeLoading,
    feeIsApproximate,
    maximumButtonAmount,
    applyMaximum,
    mainWalletSpendableBalance,
    privateWalletSpendableBalance,
    spendableBalance,
    selectedFee,
    networkFee,
    feeSelectionKey,
    latestFee,
    zcashAmountErrorCopy,
    preparedFeeUnaffordable,
    reviewBalanceSymbol
  }
}
