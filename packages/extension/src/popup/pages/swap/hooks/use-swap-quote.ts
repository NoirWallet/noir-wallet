import { useCallback, useMemo } from 'react'
import { useLocation } from 'react-router-dom'
import { useSwapPreferences } from '@/store/swap-store'
import { ZEC_DECIMALS } from '@/config/wallet'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/services/swap/rhea-swap'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import { loadQuoteDepositEvmFeePreviews } from '@/popup/services/quote-deposit-transfer-client'
import { useNativeZecSwapQuote } from './use-native-zec-swap-quote'
import { useRheaSwapQuote } from './use-rhea-swap-quote'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import { resolveNativeZecIntentsDestination } from '@/popup/services/swap-page-model'
import type { PrepareNativeZecIntentsSwapInput } from '@/popup/services/native-zec-intents-swap-client'

import { prepareSwapReview } from '../utils/quote/prepare-swap-review'
import { QUOTE_SHARED_KEYS } from '../utils/swap-page-keys'
import {
  omitSwapPageData,
  publishSwapPageFields,
  readSwapInput,
  readSwapPageState,
  setSwapPageState,
  useSwapPageStore
} from '../swap-page-store'

export function useSwapQuote(exclusive: Record<string, any>) {
  const location = useLocation()
  const addRecentRecipientAddress = useSwapPreferences(state => state.addRecentRecipientAddress)
  const { customReviewFee } = useSwapPageStore()
  const input = readSwapInput(exclusive)
  const {
    awaitingNativeDestinationRestore,
    beginQuoteReview,
    currentNetwork,
    destinationMode,
    effectiveAccountId,
    effectiveWalletId,
    executionSourceMode,
    expiredPrepareRetryKey,
    fundingSource,
    liveQuoteRequest,
    maxSelected,
    nativeConfidentialDestinations,
    nativeIntentsCatalog,
    nativeIntentsManagedAssets,
    nativeZecConfidentialAvailable,
    nativeZecShieldAvailable,
    networkFeeTier,
    pendingRheaEvmAfterApproval,
    portfolio,
    preparedQuoteTransfer,
    privateFundingMinimumRaw,
    quotePurpose,
    quoteRefreshTick,
    resolvedRefundAddress,
    setPrivateBalanceTransferReview,
    setSwapFeeError,
    sharedPairMatches,
    shieldNativeZecSwap,
    swap,
    walletOwnedSource,
    walletSourcesScope,
    zcashFundingBalance,
    zcashKeySource
  } = input

  const setQuote = useCallback((quoteResult: RheaSwapQuoteView | null) => {
    setSwapPageState({ quoteResult })
  }, [])
  const setReview = useCallback((rheaReview: RheaSwapReviewView | null) => {
    setSwapPageState({ rheaReview })
  }, [])
  const setQuoteKey = useCallback((liveQuoteKey: string | null) => {
    setSwapPageState({ liveQuoteKey })
  }, [])
  const setQuoteReceivedAt = useCallback((quoteReceivedAt: number | null) => {
    setSwapPageState({ quoteReceivedAt })
  }, [])
  const setQuoteRetryable = useCallback((quoteRetryable: boolean) => {
    setSwapPageState({ quoteRetryable })
  }, [])
  const setTransferPreparationError = useCallback((transferPreparationError: string | null) => {
    setSwapPageState({ transferPreparationError })
  }, [])
  const publicOneClickInput = useMemo((): PrepareNativeZecIntentsSwapInput | null => {
    const request = liveQuoteRequest?.request
    if (
      shieldNativeZecSwap ||
      quotePurpose !== 'wallet-swap' ||
      !swap.isZecSource ||
      fundingSource !== 'shielded' ||
      currentNetwork !== 'mainnet' ||
      !request ||
      request.confidentiality !== undefined ||
      !swap.tokenOut ||
      swap.tokenOut.isDisplaySeed === true ||
      !effectiveWalletId ||
      !effectiveAccountId
    )
      return null
    const destination = resolveNativeZecIntentsDestination(
      swap.tokenOut,
      portfolio,
      currentNetwork,
      nativeIntentsManagedAssets ?? [],
      nativeIntentsCatalog
    )
    if (!destination) return null
    return {
      network: currentNetwork,
      walletId: effectiveWalletId,
      accountId: effectiveAccountId,
      amountZats: request.amountIn,
      destination: { ...destination, recipient: request.recipient },
      refundAddress: request.sender,
      recipientType: 'DESTINATION_CHAIN',
      fundingSource: 'shielded',
      slippageBps: request.slippageBps
    }
  }, [
    liveQuoteRequest,
    shieldNativeZecSwap,
    quotePurpose,
    swap.isZecSource,
    swap.tokenOut,
    fundingSource,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    portfolio,
    nativeIntentsManagedAssets,
    nativeIntentsCatalog
  ])
  useRheaSwapQuote({
    oneClick: publicOneClickInput,
    purpose: quotePurpose,
    setQuote,
    setReview,
    setQuoteKey,
    setQuoteReceivedAt,
    setAmountOut: swap.setAmountOut,
    setDepositAddress: swap.setDepositAddress,
    setQuoteError: swap.setQuoteError,
    setIsQuoting: swap.setIsQuoting,
    setQuoteRetryable,
    setTransferPreparationError
  })

  const rheaReviewScope = liveQuoteRequest
    ? JSON.stringify([
        walletSourcesScope,
        currentNetwork,
        quotePurpose,
        liveQuoteRequest.scopeKey,
        executionSourceMode,
        destinationMode,
        maxSelected ? null : liveQuoteRequest.amount
      ])
    : null
  const scopedCustomFee = customReviewFee?.scope === rheaReviewScope ? customReviewFee : null
  const reviewingApproval = pendingRheaEvmAfterApproval !== null
  const reviewedEvmFeeSelection =
    scopedCustomFee?.approval === reviewingApproval ? scopedCustomFee.selection : undefined
  const reviewedFeeTier = reviewedEvmFeeSelection ? undefined : networkFeeTier
  const loadSourceFeeTierPreviews = useCallback(
    () =>
      preparedQuoteTransfer?.family === 'evm'
        ? loadQuoteDepositEvmFeePreviews(
            preparedQuoteTransfer,
            executionSourceMode,
            reviewedFeeTier
          )
        : Promise.resolve({}),
    [preparedQuoteTransfer, executionSourceMode, reviewedFeeTier]
  )

  const nativeIntentsRequest = useMemo(() => {
    if (!shieldNativeZecSwap) {
      return publicOneClickInput && liveQuoteRequest && rheaReviewScope
        ? { scope: rheaReviewScope, key: liveQuoteRequest.key, input: publicOneClickInput }
        : null
    }
    if (
      awaitingNativeDestinationRestore ||
      !sharedPairMatches ||
      !swap.selectionReady ||
      !swap.isZecSource ||
      !nativeIntentsCatalog.some(
        (token: { readonly assetId: string; readonly decimals: number }) =>
          token.assetId === ZEC_ZCASH_ASSET && token.decimals === ZEC_DECIMALS
      ) ||
      !swap.tokenOut ||
      swap.tokenOut.isDisplaySeed === true ||
      !swap.amountIn ||
      !effectiveWalletId ||
      !effectiveAccountId ||
      !walletSourcesScope ||
      !resolvedRefundAddress ||
      !nativeZecConfidentialAvailable ||
      !nativeZecShieldAvailable ||
      currentNetwork !== 'mainnet'
    )
      return null
    try {
      const amountZats = parseDisplayUnitAmount(swap.amountIn, ZEC_DECIMALS)
      if (BigInt(amountZats) <= 0n) return null
      const destination = resolveNativeZecIntentsDestination(
        swap.tokenOut,
        portfolio,
        currentNetwork,
        nativeIntentsManagedAssets,
        nativeIntentsCatalog,
        nativeConfidentialDestinations
      )
      if (!destination) return null
      const slippageBps = Math.round(swap.slippage * 100)
      const input = {
        network: currentNetwork,
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        amountZats,
        destination,
        refundAddress: resolvedRefundAddress,
        slippageBps,
        recipientType: 'CONFIDENTIAL_INTENTS' as const,
        userAction: 'swap' as const,
        fundingSource
      } as const
      return {
        scope: JSON.stringify([walletSourcesScope, input]),
        key: JSON.stringify([walletSourcesScope, input, quoteRefreshTick]),
        input
      }
    } catch {
      return null
    }
  }, [
    shieldNativeZecSwap,
    publicOneClickInput,
    liveQuoteRequest,
    rheaReviewScope,
    sharedPairMatches,
    swap.selectionReady,
    swap.isZecSource,
    swap.tokenOut,
    swap.amountIn,
    swap.slippage,
    effectiveWalletId,
    effectiveAccountId,
    walletSourcesScope,
    resolvedRefundAddress,
    nativeZecConfidentialAvailable,
    nativeZecShieldAvailable,
    currentNetwork,
    portfolio,
    nativeIntentsManagedAssets,
    nativeIntentsCatalog,
    nativeConfidentialDestinations,
    awaitingNativeDestinationRestore,
    fundingSource,
    quoteRefreshTick
  ])
  const handleNativeIntentsQuoteExpiry = useCallback(() => {
    // Public best-price quotes are refreshed by the input quote flow.
    setSwapPageState(state => ({
      transferPreparationError: null,
      ...(state.shieldNativeZecSwap ? {} : { viewStep: 'input' as const }),
      quoteRefreshTick: state.quoteRefreshTick + 1
    }))
  }, [])
  const nativeIntentsRequestKey = nativeIntentsRequest?.key ?? null
  const { swapQuoteProvider } = readSwapPageState()
  const nativeIntentsRoute = Boolean(
    swap.isZecSource &&
    (shieldNativeZecSwap || (swapQuoteProvider === 'one-click' && nativeIntentsRequest !== null))
  )
  publishSwapPageFields(
    {
      handleNativeIntentsQuoteExpiry,
      nativeIntentsRequest,
      nativeIntentsRequestKey,
      nativeIntentsRoute
    },
    [
      'handleNativeIntentsQuoteExpiry',
      'nativeIntentsRequest',
      'nativeIntentsRequestKey',
      'nativeIntentsRoute'
    ]
  )
  useNativeZecSwapQuote({
    setAmountOut: swap.setAmountOut,
    setDepositAddress: swap.setDepositAddress,
    setQuoteError: swap.setQuoteError,
    setIsQuoting: swap.setIsQuoting
  })
  const { nativeIntentsQuote, nativeIntentsQuoteReady } = readSwapPageState()

  const reviewLiveQuote = useCallback(
    async (
      feeTierOverride?: NetworkFeeTier,
      forceQuote = false,
      evmFeeEdit?: { approval: boolean; selection: EvmFeeSelection }
    ) => {
      await prepareSwapReview(
        {
          beginQuoteReview,
          location,
          setSwapFeeError,
          quotePurpose,
          privateFundingMinimumRaw,
          zcashFundingBalance,
          walletOwnedSource,
          zcashKeySource,
          expiredPrepareRetryKey,
          setPrivateBalanceTransferReview,
          addRecentRecipientAddress
        },
        feeTierOverride,
        forceQuote,
        evmFeeEdit
      )
    },
    [
      beginQuoteReview,
      location,
      setSwapFeeError,
      quotePurpose,
      privateFundingMinimumRaw,
      zcashFundingBalance,
      walletOwnedSource,
      zcashKeySource,
      expiredPrepareRetryKey,
      setPrivateBalanceTransferReview,
      addRecentRecipientAddress
    ]
  )

  const quote = {
    handleNativeIntentsQuoteExpiry,
    loadSourceFeeTierPreviews,
    nativeIntentsQuote,
    nativeIntentsQuoteReady,
    nativeIntentsRequest,
    nativeIntentsRequestKey,
    reviewLiveQuote,
    reviewedEvmFeeSelection,
    reviewingApproval,
    rheaReviewScope
  }
  publishSwapPageFields(quote, QUOTE_SHARED_KEYS)
  return omitSwapPageData(quote)
}
