import { useCallback, useEffect } from 'react'
import { getChainFromAssetId } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { useSwapApprovalContinuation } from './use-swap-approval-continuation'
import { useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { nativeZecQuoteTerms } from '@/popup/pages/swap/model/quote-review'
import type { SwapApprovalProgress } from '@/popup/services/transaction-progress'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { canContinueCombinedSwap } from '@/popup/pages/swap/model/rhea-evm-approval'
import { swapApprovalContinuationClient } from '@/popup/pages/swap/client/approval-continuation-client'
import {
  createSwapQuoteRefreshTarget,
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh,
  resolveSwapReviewAction
} from '@/popup/pages/swap/model/page-model'
import { useNavigate } from '../../../provider/Router'
import { useTransaction } from '../../../hooks/useTransaction'
import { useTransactionResultStore } from '@/store/transaction-result-store'

import {
  confirmNativeZecNearIntentsSwap,
  confirmWalletSigning,
  confirmZcashTransfer
} from '../utils/submit/confirm-swap-execution'
import { confirmWalletTransfer } from '../utils/submit/confirm-wallet-transfer'
import { readSwapInput, readSwapPageRefs, setSwapPageState } from '../swap-page-store'

export function useSwapSubmit(exclusive: Record<string, any>) {
  const { navigate } = useNavigate()
  const { sendTransaction } = useTransaction()
  const { setResult, updateSwapOriginTransaction } = useTransactionResultStore()
  const input = readSwapInput(exclusive)
  const {
    acceptQuoteReview,
    activeScopeRef,
    activityDomain,
    approvalToRestore,
    backgroundCombinedProgress,
    balanceAction,
    combinedApprovalNetwork,
    crossChainSendRequested,
    currentAccount,
    currentNetwork,
    describeQuoteReview,
    destinationMode,
    discardPreparedQuoteTransfer,
    effectiveAccountId,
    effectiveWalletId,
    executionSourceMode,
    feeConfirmationInFlight,
    feeEstimate,
    feeSelectionKey,
    feeTier,
    fundingSource,
    handleNativeNearIntentsQuoteExpiry,
    hasInsufficientFunds,
    isHardwareWallet,
    isLedgerWallet,
    isPreparingReview,
    isPrivateFunding,
    isQuoteReviewAccepted,
    isSending,
    latestFee,
    liveQuoteKey,
    liveQuoteRequest,
    lockedAssetFlowRequested,
    nativeNearIntentsQuote,
    nativeNearIntentsQuoteReady,
    nativeNearIntentsRequest,
    nativeNearIntentsRequestKey,
    networkFee,
    networkFeeTier,
    ordinarySwapRequested,
    pendingRheaEvmAfterApproval,
    preparedFeeUnaffordable,
    preparedQuoteTransfer,
    privateBalanceTransferRequested,
    privateBalanceTransferReview,
    privateFundingRequestId,
    privateTransferRequested,
    publicPrivacySendRequested,
    quoteResult,
    requiresRecipientAddress,
    resolvedRecipientAddress,
    resultReturnPath,
    reviewLiveQuote,
    rheaReview,
    rheaReviewScope,
    rheaSigningReview,
    selectedFee,
    setApprovalError,
    setApprovalReviewScope,
    setBackgroundCombinedProgress,
    setCombinedApprovalNetwork,
    setRefreshedNativeFeeScope,
    setSubmittedApproval,
    nativeNearIntentsRoute,
    stageQuoteReview,
    submittedApproval,
    swap,
    swapEventBase,
    transferAnalyticsKind,
    transferPreparationError,
    viewStep,
    walletSourcesScope
  } = input
  const {
    autoReviewStartedScope,
    combinedSwapConsent,
    quoteRequestSequence,
    reviewAfterQuoteRefresh
  } = readSwapPageRefs()

  const navigateToSwapResult = useCallback(
    (
      txHash?: string,
      originChain?: string,
      activityTransactionId?: string,
      signedOrder?: boolean,
      zcashTransaction?: { accountKey: string; transactionId?: string },
      approvalProgress?: SwapApprovalProgress
    ) => {
      setSwapPageState({ isPrivateFundingSubmitting: false })
      setResult(
        {
          type: 'swap',
          activityDomain,
          depositAddress: swap.depositAddress,
          status: null,
          tokenInSymbol: swap.tokenIn?.symbol || '',
          tokenOutSymbol: formatSwapReceiveSymbol(swap.tokenOut),
          amountIn: swap.amountIn,
          amountOut: swap.amountOut,
          destinationAsset: swap.tokenOut?.assetId,
          destinationChain: swap.tokenOut?.blockchain,
          originChain: originChain || getChainFromAssetId(swap.tokenIn?.assetId || ''),
          originTxHash: txHash,
          activityTransactionId,
          approvalProgress,
          ...(zcashTransaction
            ? {
                zcashAccountKey: zcashTransaction.accountKey,
                zcashTransactionId: zcashTransaction.transactionId
              }
            : {}),
          signedOrder,
          sourceExecutionMode: executionSourceMode,
          rheaQuoteHandle: quoteResult?.quoteHandle,
          ...(nativeNearIntentsQuote && swap.isZecSource
            ? {
                nativeNearIntentsQuoteHandle: nativeNearIntentsQuote.review.quoteId,
                nativeNearIntentsInternalDestination:
                  nativeNearIntentsQuote.review.recipientType === 'CONFIDENTIAL_INTENTS'
              }
            : {}),
          router:
            quoteResult?.router ??
            (nativeNearIntentsQuote?.review.recipientType === 'CONFIDENTIAL_INTENTS'
              ? 'NEAR Confidential Intents'
              : nativeNearIntentsQuote
                ? 'Near Intents'
                : undefined),
          ...(crossChainSendRequested
            ? { actionName: 'Cross-chain Send' }
            : privateTransferRequested || isPrivateFunding
              ? { actionName: balanceAction ?? 'Transfer' }
              : {}),
          ...(privateFundingRequestId
            ? { approvalRequestIdAfterFunding: privateFundingRequestId }
            : {})
        },
        resultReturnPath
      )
      navigate('/transaction-result', {
        replace:
          ordinarySwapRequested ||
          crossChainSendRequested ||
          publicPrivacySendRequested ||
          (privateBalanceTransferRequested && !privateFundingRequestId)
      })
    },
    [
      activityDomain,
      swap,
      quoteResult?.quoteHandle,
      nativeNearIntentsQuote,
      swap.isZecSource,
      navigate,
      setResult,
      privateTransferRequested,
      isPrivateFunding,
      ordinarySwapRequested,
      crossChainSendRequested,
      publicPrivacySendRequested,
      privateBalanceTransferRequested,
      privateFundingRequestId,
      resultReturnPath,
      executionSourceMode
    ]
  )

  const refreshExpiredReview = useCallback(async () => {
    if (viewStep === 'review') {
      await reviewLiveQuote()
      return
    }
    const sequence = ++quoteRequestSequence.current
    const scope = activeScopeRef.current
    const refreshTarget = createSwapQuoteRefreshTarget(liveQuoteRequest)
    setSwapPageState({ isPrivateFundingSubmitting: false })
    await discardPreparedQuoteTransfer()
    if (sequence !== quoteRequestSequence.current || scope !== activeScopeRef.current) return
    reviewAfterQuoteRefresh.current = refreshTarget
    autoReviewStartedScope.current = null
    setSwapPageState({ viewStep: 'input' })
    setSwapPageState({ quoteResult: null })
    setSwapPageState({ rheaReview: null })
    setSwapPageState({ liveQuoteKey: null })
    setSwapPageState({ quoteReceivedAt: null })
    swap.setDepositAddress('')
    setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
  }, [
    discardPreparedQuoteTransfer,
    liveQuoteRequest,
    reviewLiveQuote,
    swap.setDepositAddress,
    viewStep
  ])

  const nativeReviewScope = nativeNearIntentsRequest?.scope ?? null
  const nativeReview = nativeNearIntentsQuoteReady ? nativeNearIntentsQuote?.review : undefined
  useEffect(() => {
    if (viewStep !== 'review' || !nativeReviewScope || !nativeReview) return
    stageQuoteReview(nativeReviewScope, {
      id: nativeReview.quoteId,
      terms: nativeZecQuoteTerms(nativeReview),
      expiresAt: nativeReview.expiresAt
    })
  }, [viewStep, nativeReviewScope, nativeReview, stageQuoteReview])

  const rheaReviewId = rheaReview
    ? JSON.stringify([rheaReview.quoteHandle, rheaReview.executionId])
    : null
  const rheaReviewMatchesRequest = Boolean(
    quoteResult &&
    rheaReview &&
    quoteResult.quoteHandle === rheaReview.quoteHandle &&
    liveQuoteKey &&
    liveQuoteKey === liveQuoteRequest?.key
  )
  const rheaQuoteAccepted =
    rheaReviewMatchesRequest && isQuoteReviewAccepted(rheaReviewScope, rheaReviewId)
  const rheaReviewStatus = describeQuoteReview(rheaReviewScope, rheaReviewId)
  const nativeReviewStatus = describeQuoteReview(nativeReviewScope, nativeReview?.quoteId ?? null)
  const acceptRheaQuote = () => {
    if (
      isPreparingReview ||
      isSending ||
      reviewAfterQuoteRefresh.current ||
      transferPreparationError
    )
      return
    if (!rheaReviewMatchesRequest || !acceptQuoteReview(rheaReviewScope, rheaReviewId)) {
      void refreshExpiredReview()
    }
  }
  const reviewExpired = useQuoteReviewTimer({
    expiresAt:
      quoteResult && isRheaSwapQuoteFresh(quoteResult)
        ? getRheaSwapQuoteDeadline(quoteResult)
        : quoteResult
          ? 0
          : null,
    active: viewStep === 'review' && !nativeNearIntentsRoute && !isPreparingReview && !isSending,
    refresh:
      rheaQuoteAccepted &&
      !transferPreparationError &&
      !privateBalanceTransferRequested &&
      !publicPrivacySendRequested
        ? () => void reviewLiveQuote(undefined, true)
        : undefined,
    autoRefreshMs: 60_000
  })
  useQuoteReviewTimer({
    expiresAt: nativeNearIntentsQuote?.review.expiresAt ?? null,
    active: viewStep === 'review' && nativeNearIntentsRoute && !isSending,
    refresh:
      nativeReview && isQuoteReviewAccepted(nativeReviewScope, nativeReview.quoteId)
        ? handleNativeNearIntentsQuoteExpiry
        : undefined,
    autoRefreshMs: Number.POSITIVE_INFINITY
  })

  const handleConfirmSwap = useCallback(async () => {
    if (nativeNearIntentsRoute) {
      await confirmNativeZecNearIntentsSwap({
        isQuoteReviewAccepted,
        currentAccount,
        feeConfirmationInFlight,
        selectedFee,
        feeEstimate,
        setRefreshedNativeFeeScope,
        feeSelectionKey,
        latestFee,
        navigateToSwapResult,
        sendTransaction,
        networkFee,
        setResult,
        resultReturnPath,
        navigate
      })
      return
    }
    if (
      viewStep === 'review' &&
      (isPreparingReview ||
        isSending ||
        Boolean(transferPreparationError) ||
        !rheaReviewMatchesRequest ||
        !isQuoteReviewAccepted(rheaReviewScope, rheaReviewId))
    ) {
      if (quoteResult && !isRheaSwapQuoteFresh(quoteResult)) await refreshExpiredReview()
      return
    }
    if (
      privateBalanceTransferRequested &&
      (!privateBalanceTransferReview ||
        privateBalanceTransferReview.quoteHandle !== quoteResult?.quoteHandle ||
        privateBalanceTransferReview.executionId !== rheaReview?.executionId)
    ) {
      await refreshExpiredReview()
      return
    }
    const reviewAction = resolveSwapReviewAction({
      isZecSource: swap.isZecSource,
      hasDepositAddress: Boolean(swap.depositAddress),
      hasSigningReview: Boolean(rheaSigningReview),
      hasPreparedTransfer: Boolean(preparedQuoteTransfer)
    })
    if (reviewAction === 'unavailable') {
      await refreshExpiredReview()
      return
    }
    if (hasInsufficientFunds || preparedFeeUnaffordable) return
    if (!quoteResult || !isRheaSwapQuoteFresh(quoteResult)) {
      await refreshExpiredReview()
      return
    }
    const signingExpiresAt =
      rheaSigningReview?.review.expiresAt ??
      (preparedQuoteTransfer?.family === 'evm'
        ? preparedQuoteTransfer.review.review.expiresAt
        : null)
    if (signingExpiresAt !== null && signingExpiresAt <= Date.now()) {
      await refreshExpiredReview()
      return
    }
    if (reviewAction === 'wallet-signing' && rheaSigningReview) {
      await confirmWalletSigning({
        transferAnalyticsKind,
        navigateToSwapResult
      })
      return
    }
    if (!quoteResult || !isRheaSwapQuoteFresh(quoteResult)) {
      await refreshExpiredReview()
      return
    }
    if (reviewAction === 'zcash-transfer') {
      await confirmZcashTransfer({
        refreshExpiredReview,
        selectedFee,
        feeEstimate,
        feeConfirmationInFlight,
        feeSelectionKey,
        latestFee,
        transferAnalyticsKind,
        currentAccount,
        navigateToSwapResult,
        sendTransaction,
        networkFee,
        updateSwapOriginTransaction,
        setResult,
        resultReturnPath
      })
      return
    } else if (reviewAction === 'wallet-transfer' && preparedQuoteTransfer) {
      await confirmWalletTransfer({
        feeConfirmationInFlight,
        transferAnalyticsKind,
        setBackgroundCombinedProgress,
        setCombinedApprovalNetwork,
        setSubmittedApproval,
        setApprovalError,
        navigateToSwapResult,
        refreshExpiredReview
      })
      return
    }
  }, [
    nativeNearIntentsRoute,
    nativeNearIntentsQuoteReady,
    nativeNearIntentsQuote,
    nativeNearIntentsRequestKey,
    selectedFee,
    feeEstimate.retry,
    feeSelectionKey,
    networkFee,
    swap.depositAddress,
    swap.isZecSource,
    swap.amountIn,
    swap.addressType,
    swap.tokenIn,
    swap.tokenOut,
    currentAccount,
    isHardwareWallet,
    isLedgerWallet,
    feeTier,
    fundingSource,
    navigateToSwapResult,
    setResult,
    sendTransaction,
    swapEventBase,
    preparedQuoteTransfer,
    preparedFeeUnaffordable,
    hasInsufficientFunds,
    quoteResult,
    rheaReview,
    rheaReviewMatchesRequest,
    rheaReviewScope,
    rheaReviewId,
    nativeReviewScope,
    handleNativeNearIntentsQuoteExpiry,
    isQuoteReviewAccepted,
    isPreparingReview,
    isSending,
    liveQuoteKey,
    liveQuoteRequest,
    ordinarySwapRequested,
    crossChainSendRequested,
    publicPrivacySendRequested,
    transferPreparationError,
    viewStep,
    privateBalanceTransferRequested,
    privateBalanceTransferReview,
    effectiveWalletId,
    effectiveAccountId,
    updateSwapOriginTransaction,
    resolvedRecipientAddress,
    discardPreparedQuoteTransfer,
    refreshExpiredReview,
    pendingRheaEvmAfterApproval,
    walletSourcesScope,
    networkFeeTier,
    rheaSigningReview,
    executionSourceMode,
    destinationMode,
    requiresRecipientAddress,
    currentNetwork,
    isPrivateFunding,
    privateFundingRequestId,
    resultReturnPath,
    lockedAssetFlowRequested,
    navigate
  ])

  const backgroundApprovalId = backgroundCombinedProgress?.approvalId
  const backgroundApprovalPending =
    backgroundCombinedProgress?.status === 'approving' ||
    backgroundCombinedProgress?.status === 'submitting'
  useEffect(() => {
    if (!backgroundApprovalId || !backgroundApprovalPending) return
    let active = true
    let timer: number | undefined
    const read = async () => {
      const progress = await swapApprovalContinuationClient
        .getCombined(backgroundApprovalId)
        .catch(() => null)
      if (!active) return
      if (progress) setBackgroundCombinedProgress(progress)
      if (!progress || progress.status === 'approving' || progress.status === 'submitting') {
        timer = window.setTimeout(read, 1_000)
      }
    }
    void read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [backgroundApprovalId, backgroundApprovalPending])

  useEffect(() => {
    if (backgroundCombinedProgress?.status !== 'broadcast' || !combinedApprovalNetwork) return
    navigateToSwapResult(
      backgroundCombinedProgress.swapHash,
      getChainFromAssetId(swap.tokenIn?.assetId || ''),
      backgroundCombinedProgress.swapId,
      false,
      undefined,
      {
        ...combinedApprovalNetwork,
        status: 'confirmed',
        transactionHash: backgroundCombinedProgress.approvalHash
      }
    )
    setBackgroundCombinedProgress(null)
    setCombinedApprovalNetwork(null)
  }, [
    backgroundCombinedProgress,
    combinedApprovalNetwork,
    navigateToSwapResult,
    swap.tokenIn?.assetId
  ])

  const handleContinueAfterApproval = useSwapApprovalContinuation({
    approval: submittedApproval,
    continuation: approvalToRestore?.record,
    onError: setApprovalError,
    onApprovalSubmitted: setSubmittedApproval,
    onReady: ({ restoredQuote, reuseApprovedQuote }) => {
      if (!liveQuoteRequest) return
      if (!reuseApprovedQuote) combinedSwapConsent.current = null
      if (restoredQuote && swap.tokenOut) {
        setSwapPageState({ quoteResult: restoredQuote })
        setSwapPageState({ liveQuoteKey: liveQuoteRequest.key })
        setSwapPageState({ quoteReceivedAt: restoredQuote.receivedAt })
        swap.setAmountOut(
          formatBaseUnitDecimalAmount(restoredQuote.estimatedOut, swap.tokenOut.decimals)
        )
      }
      reviewAfterQuoteRefresh.current = createSwapQuoteRefreshTarget(liveQuoteRequest)
      setSubmittedApproval(null)
      setApprovalReviewScope(walletSourcesScope)
      setSwapPageState({ viewStep: 'input' })
      if (!reuseApprovedQuote)
        setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
    }
  })

  useEffect(() => {
    const consent = combinedSwapConsent.current
    if (!consent || viewStep !== 'review' || isPreparingReview || isSending) return
    combinedSwapConsent.current = null
    const summary = preparedQuoteTransfer?.review.review.summary
    if (
      consent.scope !== walletSourcesScope ||
      consent.requestKey !== liveQuoteRequest?.key ||
      consent.review !== rheaReview ||
      !rheaQuoteAccepted ||
      pendingRheaEvmAfterApproval ||
      summary?.schema !== 'evm.transaction.v1' ||
      !canContinueCombinedSwap(summary, consent.feeLimit, consent.transaction, consent.owner)
    ) {
      return
    }
    void handleConfirmSwap().catch(() => {})
  }, [
    handleConfirmSwap,
    isPreparingReview,
    isSending,
    liveQuoteRequest?.key,
    pendingRheaEvmAfterApproval,
    preparedQuoteTransfer,
    rheaQuoteAccepted,
    rheaReview,
    viewStep,
    walletSourcesScope
  ])

  return {
    navigateToSwapResult,
    refreshExpiredReview,
    handleConfirmSwap,
    handleContinueAfterApproval,
    nativeReviewScope,
    nativeReview,
    rheaReviewId,
    rheaReviewMatchesRequest,
    rheaQuoteAccepted,
    rheaReviewStatus,
    nativeReviewStatus,
    acceptRheaQuote,
    reviewExpired,
    backgroundApprovalPending
  }
}
