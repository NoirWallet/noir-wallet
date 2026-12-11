import { useEffect, useRef } from 'react'
import { useResumeRheaSwapReview } from './use-rhea-swap-quote'

import {
  isRheaSwapQuoteFresh,
  resolveSwapResultReturnPaths
} from '@/popup/pages/swap/model/page-model'
import { readSwapInput, readSwapPageRefs } from '../swap-page-store'
import { useSwapSubmit } from './use-swap-submit'

import { useSwapTokenActions } from './use-swap-token-actions'
import { useSwapFlowActions } from './use-swap-flow-actions'

export function useSwapPageActions(exclusive: Record<string, any>) {
  const input = readSwapInput(exclusive)
  const feeConfirmationInFlight = useRef(false)
  const {
    approvalReviewScope,
    autoReviewRequested,
    backgroundCombinedProgress,
    combinedApprovalNetwork,
    crossChainSend,
    crossChainSendRequested,
    crossChainSendScopeMatches,
    effectiveAccountId,
    effectiveWalletId,
    hasInsufficientFunds,
    isPrivateFunding,
    isPrivateFundingSubmitting,
    liveQuoteKey,
    liveQuoteRequest,
    lockedAssetFlowReady,
    mainWalletOwnedSource,
    privateBalanceTransferRequested,
    privateFundingRequestId,
    privateTransferRequested,
    publicPrivacySendFundingReady,
    publicPrivacySendRecipientReady,
    publicPrivacySendRequested,
    publicPrivacySendRouteReady,
    quoteResult,
    requestedSourceAssetId,
    resolvedRecipientAddress,
    reviewLiveQuote,
    searchParams,
    setApprovalReviewScope,
    shieldSwapSelected,
    shieldZecSource,
    sourceMode,
    swap,
    viewStep,
    walletDestinationTarget,
    walletSourcesScope
  } = input
  const { autoReviewStartedScope } = readSwapPageRefs()
  useEffect(() => {
    if (
      !autoReviewRequested ||
      viewStep !== 'input' ||
      !lockedAssetFlowReady ||
      !publicPrivacySendRouteReady ||
      !publicPrivacySendRecipientReady ||
      !publicPrivacySendFundingReady ||
      hasInsufficientFunds
    ) {
      return
    }
    const scope = [
      walletSourcesScope,
      isPrivateFunding ? 'fund' : privateTransferRequested ? 'transfer' : 'swap',
      swap.tokenIn?.assetId,
      swap.tokenOut?.assetId,
      swap.amountIn,
      resolvedRecipientAddress
    ].join(':')
    if (autoReviewStartedScope.current === scope) return

    if (isPrivateFunding || privateTransferRequested) {
      if (
        swap.isQuoting ||
        !quoteResult ||
        !liveQuoteRequest ||
        liveQuoteKey !== liveQuoteRequest.key ||
        !isRheaSwapQuoteFresh(quoteResult)
      ) {
        return
      }
    } else {
      return
    }

    autoReviewStartedScope.current = scope
    void reviewLiveQuote()
  }, [
    autoReviewRequested,
    hasInsufficientFunds,
    isPrivateFunding,
    isPrivateFundingSubmitting,
    liveQuoteKey,
    liveQuoteRequest,
    lockedAssetFlowReady,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipientReady,
    publicPrivacySendFundingReady,
    mainWalletOwnedSource,
    privateTransferRequested,
    quoteResult,
    resolvedRecipientAddress,
    reviewLiveQuote,
    swap.amountIn,
    swap.isQuoting,
    swap.tokenIn?.assetId,
    swap.tokenOut?.assetId,
    viewStep,
    walletDestinationTarget,
    walletSourcesScope
  ])

  useResumeRheaSwapReview()

  const { resultReturnPath } = resolveSwapResultReturnPaths({
    sourceAssetId: requestedSourceAssetId ?? swap.tokenIn?.assetId,
    originPath: crossChainSend?.originPath ?? searchParams.get('originPath'),
    crossChainScopeMatches: crossChainSendScopeMatches,
    crossChainSend: crossChainSendRequested,
    publicPrivacySend: publicPrivacySendRequested,
    privateBalanceTransfer: privateBalanceTransferRequested,
    privateTransfer: privateTransferRequested,
    privateFundingRequestId,
    walletId: effectiveWalletId,
    accountId: effectiveAccountId,
    sourceMode,
    shieldSelected: shieldSwapSelected,
    shieldSource: shieldZecSource
  })

  const {
    refreshExpiredReview,
    handleConfirmSwap,
    handleContinueAfterApproval,
    nativeReviewScope,
    nativeReview,
    rheaReviewMatchesRequest,
    rheaQuoteAccepted,
    rheaReviewStatus,
    nativeReviewStatus,
    acceptRheaQuote,
    reviewExpired,
    backgroundApprovalPending
  } = useSwapSubmit({
    ...exclusive,
    feeConfirmationInFlight,
    resultReturnPath
  })

  useEffect(() => {
    if (viewStep === 'review') setApprovalReviewScope(null)
  }, [viewStep])

  useEffect(() => setApprovalReviewScope(null), [walletSourcesScope])

  const resumingApprovalReview =
    walletSourcesScope !== null && approvalReviewScope === walletSourcesScope
  const flowActions = useSwapFlowActions(exclusive)
  const tokenActions = useSwapTokenActions(exclusive, {
    handleSourceModeChange: flowActions.handleSourceModeChange,
    resumingApprovalReview
  })

  const showCombinedSwapProgress = Boolean(backgroundCombinedProgress && combinedApprovalNetwork)

  return {
    ...tokenActions,
    ...flowActions,
    acceptRheaQuote,
    backgroundApprovalPending,
    handleConfirmSwap,
    handleContinueAfterApproval,
    nativeReview,
    nativeReviewScope,
    nativeReviewStatus,
    refreshExpiredReview,
    resumingApprovalReview,
    reviewExpired,
    rheaQuoteAccepted,
    rheaReviewMatchesRequest,
    rheaReviewStatus,
    showCombinedSwapProgress
  }
}
