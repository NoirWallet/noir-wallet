import { readSwapPageRefs, readSwapPageState, setSwapPageState } from '../../swap-page-store'
import { getChainFromAssetId } from '@/lib/format'
import { openMultichainHardwareSignTab } from '@/lib/hardware-tab'
import type { HardwareSignSurface } from '@/lib/hardware/sign-launcher'
import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { ANALYTICS_EVENTS, sendAnalyticsEvent } from '@/lib/analytics'
import { sendSwapDepositBroadcast, sendSwapOrTransferSubmitted } from './swap-submission-analytics'
import { hasSubmittedRheaOrigin } from '@/popup/services/swap-event-model'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { transactionFailedBeforeBroadcast } from '@/core/transactions/transaction-analytics'
import { logger } from '@/lib/logger'
import { EvmWalletClientError } from '@/popup/services/evm-wallet-client'
import { quoteDepositTransferClient } from '@/popup/services/quote-deposit-transfer-client'
import { getRheaSwapErrorMessage } from '@/popup/services/rhea-swap-client'
import { swapApprovalContinuationClient } from '@/popup/services/swap-approval-continuation-client'

export async function confirmWalletTransfer(input: {
  feeConfirmationInFlight: any
  transferAnalyticsKind: any
  setBackgroundCombinedProgress: any
  setCombinedApprovalNetwork: any
  setSubmittedApproval: any
  setApprovalError: any
  navigateToSwapResult: (
    txHash?: string,
    originChain?: string,
    activityTransactionId?: string,
    signedOrder?: boolean,
    zcashTransaction?: { accountKey: string; transactionId?: string },
    approvalProgress?: import('@/popup/services/transaction-progress').SwapApprovalProgress
  ) => void
  refreshExpiredReview: () => Promise<void>
}) {
  const {
    feeConfirmationInFlight,
    transferAnalyticsKind,
    setBackgroundCombinedProgress,
    setCombinedApprovalNetwork,
    setSubmittedApproval,
    setApprovalError,
    navigateToSwapResult,
    refreshExpiredReview
  } = input
  const {
    swapEventBase,
    pendingRheaEvmAfterApproval,
    isTransferAnalyticsFlow,
    quoteResult,
    preparedQuoteTransfer,
    ordinarySwapRequested,
    crossChainSendRequested,
    executionSourceMode,
    effectiveWalletId,
    effectiveAccountId,
    swap,
    resolvedRecipientAddress,
    liveQuoteRequest,
    currentNetwork,
    requiresRecipientAddress,
    publicPrivacySendRequested,
    isLedgerWallet,
    rheaReview,
    walletSourcesScope,
    isPrivateFunding,
    destinationMode
  } = readSwapPageState()
  const { combinedSwapConsent, pendingQuoteTransfer, quoteRequestSequence } = readSwapPageRefs()
  if (feeConfirmationInFlight.current) return
  feeConfirmationInFlight.current = true
  const submitBase = swapEventBase()
  if (!pendingRheaEvmAfterApproval) {
    sendSwapOrTransferSubmitted(isTransferAnalyticsFlow, submitBase, {
      idempotencyKey: `quote-submitted:${quoteResult.quoteHandle}`,
      extra: {
        sourceFamily: preparedQuoteTransfer.family,
        ...(isTransferAnalyticsFlow ? { kind: transferAnalyticsKind } : {})
      }
    })
  }
  setSwapPageState({ isSending: true })
  try {
    const requestSequence = quoteRequestSequence.current
    const reviewedCombined = pendingRheaEvmAfterApproval?.combined
    if (
      (ordinarySwapRequested || crossChainSendRequested) &&
      reviewedCombined &&
      preparedQuoteTransfer.family === 'evm'
    ) {
      const { graph, review } = preparedQuoteTransfer.review
      const input = {
        approvalId: graph.root.id,
        approvalFingerprint: review.payloadFingerprint.digestHex,
        binding: reviewedCombined.binding,
        executionMode: executionSourceMode,
        feeBudgetWei: (
          reviewedCombined.limit.approvalFeeWei + reviewedCombined.limit.swapFeeWei
        ).toString(),
        feeSelection: reviewedCombined.feeSelection
      }
      const progress = await swapApprovalContinuationClient
        .startCombined(input)
        .catch(async error => {
          const existing = await swapApprovalContinuationClient
            .getCombined(input.approvalId)
            .catch(() => null)
          if (!existing) throw error
          return existing
        })
      pendingQuoteTransfer.current = null
      setSwapPageState({ preparedQuoteTransfer: null })
      setSwapPageState({ pendingRheaEvmAfterApproval: null })
      setBackgroundCombinedProgress(progress)
      setCombinedApprovalNetwork({
        chainId: preparedQuoteTransfer.source.chain.chain.id,
        networkName: preparedQuoteTransfer.source.chain.chain.displayName
      })
      setSwapPageState({ viewStep: 'approval-pending' })
      return
    }
    const submission = await quoteDepositTransferClient.approve(preparedQuoteTransfer)
    pendingQuoteTransfer.current = null
    setSwapPageState({ preparedQuoteTransfer: null })
    if (submission.value.status === 'external-signature-required') {
      const approvalTransactionId = submission.value.transactionId
      const fromSidePanel = isSidePanelSurface(window.location.search)
      let signer: HardwareSignSurface
      try {
        if (pendingRheaEvmAfterApproval) {
          if (
            submission.family !== 'evm' ||
            !effectiveWalletId ||
            !effectiveAccountId ||
            !swap.tokenIn ||
            !swap.tokenOut ||
            !resolvedRecipientAddress ||
            !quoteResult ||
            !liveQuoteRequest
          )
            throw new Error('Swap approval context changed. Review the Swap again.')
          await swapApprovalContinuationClient.save({
            transactionId: approvalTransactionId,
            network: currentNetwork,
            walletId: effectiveWalletId,
            accountId: effectiveAccountId,
            chainId: preparedQuoteTransfer.source.chain.chain.id,
            token: pendingRheaEvmAfterApproval.approval.token,
            spender: pendingRheaEvmAfterApproval.approval.spender,
            owner: preparedQuoteTransfer.source.refundAddress,
            amountRaw: pendingRheaEvmAfterApproval.approval.amountRaw,
            sourceAssetId: swap.tokenIn.assetId,
            destinationAssetId: swap.tokenOut.assetId,
            amountIn: swap.amountIn,
            recipientAddress: resolvedRecipientAddress,
            sourceMode: executionSourceMode,
            destinationMode,
            customRecipient: requiresRecipientAddress,
            quoteHandle: quoteResult.quoteHandle,
            quoteRequestKey: liveQuoteRequest.key,
            ...(publicPrivacySendRequested ? { purpose: 'public-private-send' as const } : {})
          })
        }
        signer = await openMultichainHardwareSignTab(
          approvalTransactionId,
          submission.family === 'bitcoin' ? 'bitcoin' : 'evm',
          fromSidePanel
        )
      } catch (handoffError) {
        if (pendingRheaEvmAfterApproval) {
          await swapApprovalContinuationClient.clear(approvalTransactionId).catch(() => {})
        }
        await quoteDepositTransferClient.reject(preparedQuoteTransfer)
        throw handoffError
      }
      if (
        isLedgerWallet &&
        submission.family === 'evm' &&
        pendingRheaEvmAfterApproval &&
        fromSidePanel
      ) {
        setSubmittedApproval({
          graph: submission.value.graph,
          owner: preparedQuoteTransfer.source.refundAddress,
          executionMode: executionSourceMode,
          signer: { ...signer, expiresAt: submission.value.expiresAt },
          ...pendingRheaEvmAfterApproval.approval
        })
        setApprovalError(null)
        setSwapPageState({ pendingRheaEvmAfterApproval: null })
        setSwapPageState({ viewStep: 'approval-pending' })
      } else {
        window.close()
      }
      return
    }
    if (pendingRheaEvmAfterApproval) {
      if (submission.value.status !== 'broadcast') {
        setSwapPageState({ isPrivateFundingSubmitting: false })
        setSwapPageState({ pendingRheaEvmAfterApproval: null })
        setSwapPageState({ viewStep: 'input' })
        setSwapPageState({ quoteResult: null })
        setSwapPageState({ rheaReview: null })
        setSwapPageState({ liveQuoteKey: null })
        swap.setQuoteError(
          'Token approval is signed but still waiting to broadcast. Resume it from Activity before requesting a new quote.'
        )
        return
      }
      const combined = pendingRheaEvmAfterApproval.combined
      if (
        combined &&
        rheaReview &&
        walletSourcesScope &&
        liveQuoteRequest &&
        quoteRequestSequence.current === requestSequence
      ) {
        combinedSwapConsent.current = {
          scope: walletSourcesScope,
          requestKey: liveQuoteRequest.key,
          review: rheaReview,
          feeLimit: combined.limit,
          transaction: combined.transaction,
          owner: preparedQuoteTransfer.source.refundAddress
        }
      }
      setSubmittedApproval({
        graph: submission.value.graph,
        owner: preparedQuoteTransfer.source.refundAddress,
        executionMode: executionSourceMode,
        ...pendingRheaEvmAfterApproval.approval
      })
      setApprovalError(null)
      setSwapPageState({ pendingRheaEvmAfterApproval: null })
      setSwapPageState({ viewStep: 'approval-pending' })
      return
    }
    if (!isTransferAnalyticsFlow && hasSubmittedRheaOrigin(submission.value.graph)) {
      sendSwapDepositBroadcast(submitBase, quoteResult.quoteHandle)
    }
    const origin = submission.value.graph.segments.find(segment => segment.role === 'origin')
    navigateToSwapResult(
      origin?.evidence?.transactionHash,
      getChainFromAssetId(swap.tokenIn?.assetId || ''),
      submission.value.graph.root.id
    )
    return true
  } catch (error) {
    if (!pendingRheaEvmAfterApproval) {
      const reviewGraph = preparedQuoteTransfer.review.graph
      const latest = await new IndexedDbTransactionRepository()
        .get(reviewGraph.root.scope, reviewGraph.root.id)
        .catch(() => null)
      if (latest && transactionFailedBeforeBroadcast(latest)) {
        sendAnalyticsEvent(
          isTransferAnalyticsFlow ? ANALYTICS_EVENTS.SEND_FAILED : ANALYTICS_EVENTS.SWAP_FAILED,
          {
            ...submitBase,
            idempotencyKey: `quote-submission-failed:${quoteResult.quoteHandle}`,
            extra: {
              ...submitBase.extra,
              sourceFamily: preparedQuoteTransfer.family,
              ...(isTransferAnalyticsFlow ? { kind: transferAnalyticsKind } : {})
            }
          }
        )
      }
    }
    if (isPrivateFunding) {
      setSwapPageState({ isPrivateFundingSubmitting: false })
    }
    if (
      preparedQuoteTransfer.family === 'evm' &&
      error instanceof EvmWalletClientError &&
      error.code === 'expired'
    ) {
      await refreshExpiredReview()
      return
    }
    logger.warn(
      '[Swap] Transaction execution failed',
      effectiveWalletId ?? undefined,
      effectiveAccountId ?? undefined,
      error
    )
    const message = getRheaSwapErrorMessage(error)
    setSwapPageState({ transferPreparationError: message })
  } finally {
    feeConfirmationInFlight.current = false
    setSwapPageState({ isSending: false })
  }
}
