import { ZCASH_FEE_QUOTE_EXPIRED, ZcashFeeQuoteExpiredError } from '@/core/zcash/transfer-result'
import { useWalletStore } from '@/store/wallet-store'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { getChainFromAssetId } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { getNativeZecNearIntentsSwap } from '@/popup/pages/swap/client/native-zec-swap-client'
import { nativeZecNearIntentsReviewChanged } from '@/services/clients/near-intents/native-zec-swap'
import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { PAGE_IDS } from '@/lib/analytics'
import {
  hasSubmittedRheaOrigin,
  resolveSwapAnalyticsContext
} from '@/popup/pages/swap/model/event-model'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { classifyError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { resolveRheaSwapDestinationIdentity } from '@/popup/pages/swap/model/quote-deposit-transfer-client'
import { rheaSwapClient } from '@/popup/pages/swap/client/rhea-swap-client'
import { getRheaSwapErrorMessage } from '@/popup/pages/swap/client/rhea/errors'
import { getRheaSwapQuoteDeadline, isRheaSwapQuoteFresh } from '@/popup/pages/swap/model/page-model'
import { handoffZcashHardwareSwapSign } from './zcash-hardware-sign'
import { sendSwapDepositBroadcast, sendSwapOrTransferSubmitted } from './swap-submission-analytics'
import { readSwapPageRefs, readSwapPageState, setSwapPageState } from '../../swap-page-store'

export async function confirmNativeZecNearIntentsSwap(input: {
  isQuoteReviewAccepted: any
  currentAccount: any
  feeConfirmationInFlight: any
  selectedFee: any
  feeEstimate: any
  setRefreshedNativeFeeScope: any
  feeSelectionKey: any
  latestFee: any
  navigateToSwapResult: (
    txHash?: string,
    originChain?: string,
    activityTransactionId?: string,
    signedOrder?: boolean,
    zcashTransaction?: { accountKey: string; transactionId?: string },
    approvalProgress?: import('@/popup/services/transaction-progress').SwapApprovalProgress
  ) => void
  sendTransaction: any
  networkFee: any
  setResult: any
  resultReturnPath: any
  navigate: any
}) {
  const {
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
  } = input
  const page = readSwapPageState()
  const {
    viewStep,
    nativeNearIntentsQuoteReady,
    nativeNearIntentsQuote,
    nativeNearIntentsRequestKey,
    effectiveWalletId,
    effectiveAccountId,
    swap,
    hasInsufficientFunds,
    isSending,
    currentNetwork,
    feeTier,
    handleNativeNearIntentsQuoteExpiry,
    isHardwareWallet,
    fundingSource,
    ordinarySwapRequested
  } = page
  const nativeReviewScope = page.nativeNearIntentsRequest?.scope ?? null
  const { nativeNearIntentsSubmittingQuoteId, quoteRequestSequence } = readSwapPageRefs()
  if (
    viewStep !== 'review' ||
    !nativeNearIntentsQuoteReady ||
    !nativeNearIntentsQuote ||
    !nativeNearIntentsRequestKey ||
    !isQuoteReviewAccepted(nativeReviewScope, nativeNearIntentsQuote.review.quoteId) ||
    !effectiveWalletId ||
    !effectiveAccountId ||
    !currentAccount ||
    !swap.tokenOut ||
    hasInsufficientFunds ||
    isSending ||
    feeConfirmationInFlight.current
  )
    return
  const review = nativeNearIntentsQuote.review
  if (!selectedFee.ready || !selectedFee.feeQuote) {
    feeEstimate.retry()
    return
  }
  feeConfirmationInFlight.current = true
  setSwapPageState({ isSending: true })
  setRefreshedNativeFeeScope(null)
  setSwapPageState({ transferPreparationError: null })
  const sequence = quoteRequestSequence.current
  const isCurrentReview = () => {
    const active = useWalletStore.getState()
    return (
      sequence === quoteRequestSequence.current &&
      readSwapPageState().nativeNearIntentsRequest?.key === nativeNearIntentsRequestKey &&
      active.currentNetwork === currentNetwork &&
      active.currentWalletId === effectiveWalletId &&
      active.currentAccountId === effectiveAccountId
    )
  }
  const refreshFee = () => {
    setRefreshedNativeFeeScope(nativeReviewScope)
    feeEstimate.retry()
  }
  try {
    const feeKey = feeSelectionKey
    const feeQuote = selectedFee.feeQuote
    const current = await getNativeZecNearIntentsSwap(review.quoteId)
    if (!isCurrentReview()) return
    if (
      nativeZecNearIntentsReviewChanged({
        current,
        reviewed: review,
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        checkRefundAddress: true
      })
    )
      throw new Error('Intents Swap quote changed. Review again.')
    const currentFee = await zcashWalletRuntimeClient.getFeeQuote()
    if (!isCurrentReview() || latestFee.current.feeSelectionKey !== feeKey) return
    if (currentFee.id !== feeQuote.id || feeQuote.expiresAt <= Date.now()) {
      refreshFee()
      return
    }
    const marginalFeeZats = marginalFeeForTier(feeTier, feeQuote.standardMarginalFeeZats)
    const estimate = await zcashWalletRuntimeClient.estimateTransferFee({
      to: review.depositAddress,
      amount: review.amountZec,
      fundingSource,
      marginalFeeZats,
      feeQuoteId: feeQuote.id
    })
    if (!isCurrentReview() || latestFee.current.feeSelectionKey !== feeKey) return
    if (review.expiresAt <= Date.now() + 5_000) {
      handleNativeNearIntentsQuoteExpiry()
      return
    }
    if (estimate.feeQuote.id !== feeQuote.id || estimate.feeZats !== String(selectedFee.feeZats)) {
      refreshFee()
      return
    }
    const monitorParams = {
      depositAddress: review.depositAddress,
      tokenInSymbol: 'ZEC',
      tokenOutSymbol: formatSwapReceiveSymbol(swap.tokenOut),
      amountOut: formatBaseUnitDecimalAmount(review.expectedOutputRaw, swap.tokenOut.decimals),
      actionName: 'Swap',
      originChain: 'zcash',
      destinationChain: swap.tokenOut.blockchain
    }
    nativeNearIntentsSubmittingQuoteId.current = review.quoteId
    if (isHardwareWallet) {
      const request = {
        kind: 'swap' as const,
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        to: review.depositAddress,
        amount: review.amountZec,
        displayTo: review.destination.recipient,
        quoteBinding: review.quoteBinding,
        monitorParams,
        fundingSource,
        marginalFeeZats,
        feeQuoteId: feeQuote.id,
        feeTier
      }
      const outcome = await handoffZcashHardwareSwapSign(request)
      if ('closed' in outcome) return
      if (outcome.status === 'success') {
        navigateToSwapResult(outcome.txHash, 'zcash', outcome.transactionId, false, {
          accountKey: outcome.accountKey,
          transactionId: outcome.transactionId
        })
      } else if (outcome.status === 'timeout') {
        setSwapPageState({ transferPreparationError: 'Hardware signing timed out.' })
      }
      return
    }
    const result = await sendTransaction({
      to: review.depositAddress,
      amount: review.amountZec,
      from: currentAccount.addresses[fundingSource],
      fromType: fundingSource,
      txType: 'swap',
      displayTo: review.destination.recipient,
      quoteBinding: review.quoteBinding,
      monitorParams,
      marginalFeeZats,
      feeQuoteId: feeQuote.id,
      feeTier,
      fee: networkFee,
      expectedAccountKey: buildAccountKey(currentNetwork, effectiveWalletId, effectiveAccountId)
    })
    if (!isCurrentReview()) return
    if (result.step === 'success' || result.step === 'pending' || result.txHash) {
      navigateToSwapResult(
        result.txHash,
        'zcash',
        result.transactionId,
        false,
        result.accountKey
          ? { accountKey: result.accountKey, transactionId: result.transactionId }
          : undefined
      )
      return
    }
    if (result.failureCode === ZCASH_FEE_QUOTE_EXPIRED) {
      refreshFee()
      handleNativeNearIntentsQuoteExpiry()
      return
    }
    setResult(
      {
        type: 'zcash',
        step: 'failed',
        amount: review.amountZec,
        customTitle: 'Swap Failed',
        error: result.error
      },
      resultReturnPath
    )
    navigate('/transaction-result', { replace: ordinarySwapRequested })
  } catch (error) {
    if (!isCurrentReview()) return
    if (error instanceof ZcashFeeQuoteExpiredError) refreshFee()
    else setSwapPageState({ transferPreparationError: classifyError(error).userMessage })
  } finally {
    setSwapPageState({ isSending: false })
    feeConfirmationInFlight.current = false
  }
  return
}

export async function confirmWalletSigning(input: {
  transferAnalyticsKind: any
  navigateToSwapResult: (
    txHash?: string,
    originChain?: string,
    activityTransactionId?: string,
    signedOrder?: boolean,
    zcashTransaction?: { accountKey: string; transactionId?: string },
    approvalProgress?: import('@/popup/services/transaction-progress').SwapApprovalProgress
  ) => void
}) {
  const { transferAnalyticsKind, navigateToSwapResult } = input
  const {
    rheaSigningReview,
    swapEventBase,
    isTransferAnalyticsFlow,
    swap,
    isPrivateFunding,
    effectiveWalletId,
    effectiveAccountId
  } = readSwapPageState()
  const { pendingRheaSigningQuote } = readSwapPageRefs()
  const signingReview = rheaSigningReview.review
  const submitBase = swapEventBase()
  sendSwapOrTransferSubmitted(isTransferAnalyticsFlow, submitBase, {
    idempotencyKey: `quote-submitted:${signingReview.quoteHandle}`,
    extra: {
      sourceFamily:
        rheaSigningReview.kind === 'evm-signature'
          ? 'evm'
          : rheaSigningReview.kind === 'solana-transaction'
            ? 'solana'
            : 'near',
      ...(isTransferAnalyticsFlow ? { kind: transferAnalyticsKind } : {})
    }
  })
  setSwapPageState({ isSending: true })
  try {
    const signedOrder = await (rheaSigningReview.kind === 'evm-signature'
      ? rheaSwapClient.confirmEvmSignature(
          signingReview.quoteHandle,
          signingReview.payloadFingerprint
        )
      : rheaSigningReview.kind === 'solana-transaction'
        ? rheaSwapClient.confirmSolanaTransaction(
            signingReview.quoteHandle,
            signingReview.payloadFingerprint
          )
        : rheaSwapClient.confirmNearTransactionBatch(
            signingReview.quoteHandle,
            signingReview.payloadFingerprint
          ))
    pendingRheaSigningQuote.current = null
    setSwapPageState({ rheaSigningReview: null })
    if (!isTransferAnalyticsFlow && hasSubmittedRheaOrigin(signedOrder.graph)) {
      sendSwapDepositBroadcast(submitBase, signingReview.quoteHandle)
    }
    navigateToSwapResult(
      undefined,
      getChainFromAssetId(swap.tokenIn?.assetId || ''),
      signedOrder.graph.root.id,
      rheaSigningReview.kind === 'evm-signature'
    )
  } catch (error) {
    if (isPrivateFunding) {
      setSwapPageState({ isPrivateFundingSubmitting: false })
    }
    logger.warn(
      '[Swap] Signed execution failed',
      effectiveWalletId ?? undefined,
      effectiveAccountId ?? undefined,
      error
    )
    const message = getRheaSwapErrorMessage(error)
    setSwapPageState({ transferPreparationError: message })
  } finally {
    setSwapPageState({ isSending: false })
  }
  return
}

export async function confirmZcashTransfer(input: {
  refreshExpiredReview: () => Promise<void>
  selectedFee: any
  feeEstimate: any
  feeConfirmationInFlight: any
  feeSelectionKey: any
  latestFee: any
  transferAnalyticsKind: any
  currentAccount: any
  navigateToSwapResult: (
    txHash?: string,
    originChain?: string,
    activityTransactionId?: string,
    signedOrder?: boolean,
    zcashTransaction?: { accountKey: string; transactionId?: string },
    approvalProgress?: import('@/popup/services/transaction-progress').SwapApprovalProgress
  ) => void
  sendTransaction: any
  networkFee: any
  updateSwapOriginTransaction: any
  setResult: any
  resultReturnPath: any
}) {
  const {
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
  } = input
  const {
    rheaReview,
    swap,
    quoteResult,
    isTransferAnalyticsFlow,
    feeTier,
    isPrivateFunding,
    swapEventBase,
    isHardwareWallet,
    fundingSource,
    effectiveWalletId,
    effectiveAccountId,
    portfolio,
    executionSourceMode
  } = readSwapPageState()
  const { quoteRequestSequence } = readSwapPageRefs()
  if (
    rheaReview?.execution.kind !== 'zcash-transfer' ||
    rheaReview.execution.target !== swap.depositAddress
  ) {
    await refreshExpiredReview()
    return
  }
  if (!selectedFee.ready || !selectedFee.feeQuote) {
    feeEstimate.retry()
    return
  }
  if (feeConfirmationInFlight.current) return
  feeConfirmationInFlight.current = true
  try {
    const reviewedFee = selectedFee
    const reviewedFeeQuote = selectedFee.feeQuote
    const reviewedKey = feeSelectionKey
    const reviewSequence = quoteRequestSequence.current
    try {
      const currentQuote = await zcashWalletRuntimeClient.getFeeQuote()
      if (
        reviewSequence !== quoteRequestSequence.current ||
        latestFee.current.feeSelectionKey !== reviewedKey ||
        !latestFee.current.ready ||
        latestFee.current.feeQuote?.id !== reviewedFeeQuote.id ||
        latestFee.current.feeZats !== reviewedFee.feeZats ||
        currentQuote.id !== reviewedFeeQuote.id ||
        reviewedFeeQuote.expiresAt <= Date.now()
      ) {
        feeEstimate.retry()
        return
      }
    } catch {
      feeEstimate.retry()
      return
    }
    const quoteBinding =
      quoteResult && rheaReview
        ? {
            provider: 'rhea-cross-chain-dex' as const,
            ...(isTransferAnalyticsFlow ? { userAction: 'transfer' as const } : {}),
            quoteHandle: quoteResult.quoteHandle,
            executionId: rheaReview.executionId,
            router: rheaReview.router,
            isCrossChain: rheaReview.isCrossChain,
            destinationChain: swap.tokenOut?.blockchain,
            depositAddress: swap.depositAddress,
            originAsset: swap.tokenIn?.assetId,
            destinationAsset: swap.tokenOut?.assetId,
            expectedAmountOut: rheaReview.estimatedOut,
            minAmountOut: rheaReview.minAmountOut,
            recipient: quoteResult.recipient,
            deadline: getRheaSwapQuoteDeadline(quoteResult)
          }
        : undefined

    const marginalFeeZats = marginalFeeForTier(feeTier, reviewedFeeQuote.standardMarginalFeeZats)

    try {
      const updatedEstimate = await zcashWalletRuntimeClient.estimateTransferFee({
        to: swap.depositAddress,
        amount: swap.amountIn,
        fundingSource,
        marginalFeeZats,
        feeQuoteId: reviewedFeeQuote.id
      })
      if (
        updatedEstimate.feeQuote.id !== reviewedFeeQuote.id ||
        updatedEstimate.feeZats !== String(reviewedFee.feeZats) ||
        Number(updatedEstimate.marginalFeeZats) !== marginalFeeZats ||
        updatedEstimate.feeQuote.expiresAt <= Date.now() ||
        latestFee.current.feeSelectionKey !== reviewedKey ||
        !latestFee.current.ready ||
        latestFee.current.feeQuote?.id !== reviewedFeeQuote.id ||
        latestFee.current.feeZats !== reviewedFee.feeZats ||
        reviewSequence !== quoteRequestSequence.current
      ) {
        feeEstimate.retry()
        return
      }
    } catch {
      if (isPrivateFunding) {
        setSwapPageState({ isPrivateFundingSubmitting: false })
      }
      feeEstimate.retry()
      return
    }

    if (!isRheaSwapQuoteFresh(quoteResult)) {
      await refreshExpiredReview()
      return
    }

    const submitBase = swapEventBase()
    sendSwapOrTransferSubmitted(isTransferAnalyticsFlow, submitBase, {
      extra: {
        hardware: isHardwareWallet,
        funding_source: fundingSource,
        ...(isTransferAnalyticsFlow ? { kind: transferAnalyticsKind } : {})
      }
    })

    // Hardware wallets sign the deposit transfer via QR in a dedicated tab
    if (isHardwareWallet) {
      const { currentWalletId } = useWalletStore.getState()
      if (!currentWalletId || !currentAccount) return
      const request = {
        kind: 'swap' as const,
        walletId: currentWalletId,
        accountId: currentAccount.id,
        to: swap.depositAddress,
        amount: swap.amountIn,
        displayTo: quoteResult.recipient,
        quoteBinding,
        fundingSource,
        marginalFeeZats,
        feeQuoteId: reviewedFeeQuote.id,
        feeTier
      }
      if (!isSidePanelSurface(window.location.search)) {
        await handoffZcashHardwareSwapSign(request)
        return
      }

      setSwapPageState({ isSending: true })
      try {
        const result = await handoffZcashHardwareSwapSign(request)
        if ('closed' in result) return
        if (result.status === 'success') {
          navigateToSwapResult(result.txHash, 'zcash', result.transactionId, false, {
            accountKey: result.accountKey,
            transactionId: result.transactionId
          })
        } else if (result.status === 'timeout') {
          setSwapPageState({ transferPreparationError: 'Hardware signing timed out.' })
        }
      } catch (cause) {
        setSwapPageState({ transferPreparationError: classifyError(cause).userMessage })
      } finally {
        setSwapPageState({ isSending: false })
      }
      return
    }

    navigateToSwapResult(undefined, 'zcash')
    setSwapPageState({ isSending: true })

    let result: Awaited<ReturnType<typeof sendTransaction>>
    try {
      const fromAddress = currentAccount?.addresses[fundingSource] || ''
      result = await sendTransaction({
        to: swap.depositAddress,
        amount: swap.amountIn,
        from: fromAddress,
        fromType: fundingSource,
        txType: 'swap',
        displayTo: quoteResult.recipient,
        quoteBinding,
        marginalFeeZats,
        feeQuoteId: reviewedFeeQuote.id,
        feeTier,
        fee: networkFee,
        analytics: {
          pageId: PAGE_IDS.SWAP,
          fundingSource,
          outputSymbol: swap.tokenOut?.symbol,
          direction: resolveSwapAnalyticsContext({
            sourceFamily: 'zcash',
            destinationBlockchain: swap.tokenOut?.blockchain,
            destinationChainId: swap.tokenOut?.rheaChainId,
            isTransfer: isTransferAnalyticsFlow,
            executionSourceMode
          }).direction
        },
        onCreated: (transaction: { id: string }, accountKey: string) =>
          updateSwapOriginTransaction(
            'zcash',
            undefined,
            { accountKey, transactionId: transaction.id },
            quoteResult.quoteHandle
          )
      })
    } catch (cause) {
      result = { step: 'failed', error: classifyError(cause).userMessage }
    } finally {
      setSwapPageState({ isSending: false })
    }

    if (result.step === 'success') {
      if (result.txHash && result.transactionId && result.accountKey) {
        updateSwapOriginTransaction(
          'zcash',
          result.txHash,
          { accountKey: result.accountKey, transactionId: result.transactionId },
          quoteResult.quoteHandle
        )
      }
      if (
        result.txHash &&
        result.transactionId &&
        result.accountKey &&
        quoteResult &&
        rheaReview &&
        effectiveWalletId &&
        effectiveAccountId
      ) {
        try {
          await rheaSwapClient.recordTransactionSubmission(quoteResult.quoteHandle, result.txHash)
          const outcomes = await Promise.allSettled([
            rheaSwapClient.startMonitoring({
              quoteHandle: quoteResult.quoteHandle,
              accountKey: result.accountKey,
              walletId: effectiveWalletId,
              accountId: effectiveAccountId,
              transactionId: result.transactionId,
              isCrossChain: rheaReview.isCrossChain,
              destinationAsset: swap.tokenOut
                ? resolveRheaSwapDestinationIdentity(swap.tokenOut, portfolio).assetId
                : undefined,
              destinationChain: swap.tokenOut?.blockchain
            }),
            rheaSwapClient.reportSubmission(quoteResult.quoteHandle)
          ])
          if (outcomes.some(outcome => outcome.status === 'rejected')) {
            logger.warn('[Swap] Post-broadcast status setup incomplete')
          }
        } catch {
          logger.warn('[Swap] Post-broadcast submission recording failed')
        }
      }
    } else if (result.step === 'pending') {
      const currentResult = useTransactionResultStore.getState().data
      if (currentResult?.type === 'swap' && currentResult.depositAddress === swap.depositAddress) {
        setResult(
          {
            type: 'zcash',
            step: 'pending',
            amount: swap.amountIn,
            error: result.error,
            accountKey: result.accountKey,
            transactionId: result.transactionId,
            timestamp: result.timestamp
          },
          resultReturnPath
        )
      }
    } else {
      setResult(
        {
          type: 'zcash',
          step: 'failed',
          amount: swap.amountIn,
          customTitle: 'Swap Failed',
          customDescription: result.error || 'Failed to send ZEC to deposit address.',
          error: result.error
        },
        resultReturnPath
      )
    }
  } finally {
    feeConfirmationInFlight.current = false
  }
}
