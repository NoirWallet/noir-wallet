import { useCallback, useEffect, useRef } from 'react'
import { useTranslation } from '@/i18n'
import {
  canRestoreSwapApprovalSource,
  resolveSwapApprovalDestination
} from '@/services/swap/swap-page-model'
import { resolveSwapApprovalTokenPair } from '@/services/swap/swap-token-selection'
import {
  useSwapApprovalContinuation,
  type SubmittedSwapApproval,
  type SwapApprovalError
} from '@/popup/hooks/useSwapApprovalContinuation'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useSwapAccount, useSwapStore, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { useSwapQuoteReview } from '@/popup/pages/swap/hooks/use-swap-quote-review'
import type { useSwapMode } from '@/popup/pages/swap/hooks/use-swap-mode'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type QuoteReview = ReturnType<typeof useSwapQuoteReview>

export function useSwapApprovalResume(
  publicSwap: PublicSwap | null,
  review: QuoteReview,
  { restore, restoredId }: ReturnType<typeof useSwapMode>
) {
  const { t } = useTranslation()
  const { getState } = useSwapStore()
  const { walletId, accountId, activeAccount, portfolio, zcashOptions } = useSwapAccount()
  const patch = useSwapWorkflowState(state => state.patch)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const submittedApproval = useSwapWorkflowState(state => state.submittedApproval)
  const recovering = useSwapWorkflowState(state => state.recoveringApproval)
  const recoveryKey = useSwapWorkflowState(state => state.approvalRecoveryKey)
  const combined = useSwapWorkflowState(state => state.combinedProgress)
  const quote = useSwapWorkflowState(state => state.quote)
  const quoteKey = useSwapWorkflowState(state => state.quoteKey)
  const tokenIn = useSwapWorkflowState(state => state.tokenIn)
  const tokenOut = useSwapWorkflowState(state => state.tokenOut)
  const amountIn = useSwapWorkflowState(state => state.amountIn)
  const recipientAddress = useSwapWorkflowState(state => state.recipientAddress)
  const domain = useSwapWorkflowState(state => state.domain)
  const preparing = useRef(false)
  const sourceMode = publicSwap?.sourceMode ?? (domain === 'private' ? 'private' : 'main')

  useEffect(() => {
    if (!restore || !publicSwap || restoredId.current === restore.record.transactionId) return
    const { swap, receiveTargets } = publicSwap
    if (swap.areTokensLoading || swap.destinationTokensLoading || !activeAccount || !portfolio)
      return
    const { record } = restore
    const pair = resolveSwapApprovalTokenPair({
      sourceAssetId: record.sourceAssetId,
      destinationAssetId: record.destinationAssetId,
      sourceTokens: swap.sourceTokens,
      destinationTokens: swap.destinationTokens
    })
    if (!pair) {
      swap.setQuoteError(t('swap.assetsUnavailable'))
      return
    }
    if (!publicSwap.receiveTargetsReady) return
    if (
      !canRestoreSwapApprovalSource(
        record,
        pair.tokenIn,
        activeAccount,
        portfolio,
        receiveTargets,
        publicSwap.privateExecutionAddresses
      )
    ) {
      swap.setQuoteError(t('swap.resumeFailed'))
      return
    }
    const destination = resolveSwapApprovalDestination(
      record,
      pair.tokenOut,
      portfolio,
      receiveTargets,
      publicSwap.privateExecutionAddresses,
      zcashOptions
    )
    if (!destination) {
      swap.setQuoteError(t('swap.destinationChanged'))
      return
    }
    const restored = swap.restoreSelection({
      sourceMode: record.sourceMode,
      sourceAssetId: record.sourceAssetId,
      destinationAssetId: record.destinationAssetId,
      amountIn: record.amountIn,
      recipientAddress: ''
    })
    if (!restored) {
      swap.setQuoteError(t('swap.restoreChanged'))
      return
    }
    if (destination.zcashType) swap.setAddressType(destination.zcashType)
    restoredId.current = record.transactionId
    patch({
      submittedApproval: restore.submittedApproval,
      viewStep: 'approval-pending'
    })
  }, [activeAccount, patch, portfolio, publicSwap, restore, restoredId, t, zcashOptions])

  const requestKey = publicSwap?.liveQuoteRequest?.key
  const onError = useCallback(
    (error: SwapApprovalError | null) =>
      patch({
        approvalError: error?.message ?? null,
        approvalFailed: error?.approvalFailed ?? false
      }),
    [patch]
  )
  const onApprovalSubmitted = useCallback(
    (approval: SubmittedSwapApproval) => patch({ submittedApproval: approval }),
    [patch]
  )
  const resumeCombined = useCallback(() => {
    const state = getState()
    if (
      !requestKey ||
      !state.scopeKey ||
      state.combinedProgress?.status !== 'review-required' ||
      state.viewStep !== 'approval-pending' ||
      state.recoveringApproval ||
      state.preparing ||
      state.sending
    )
      return
    patch({ recoveringApproval: true, approvalRecoveryKey: requestKey, approvalError: null })
    void review.reviewPublic(undefined, {
      requestKey,
      reuseApprovedQuote: state.combinedProgress.reason === 'fee-cap-exceeded'
    })
  }, [getState, patch, requestKey, review.reviewPublic])

  useEffect(() => {
    if (combined?.status === 'review-required' && combined.reason) resumeCombined()
  }, [combined, resumeCombined])

  const continueApproval = useSwapApprovalContinuation({
    phase: viewStep === 'progress' ? 'input' : viewStep,
    approval: recovering ? null : submittedApproval,
    continuation: restore?.record,
    walletId,
    accountId,
    intent: {
      sourceAssetId: tokenIn?.assetId,
      destinationAssetId: tokenOut?.assetId,
      amountIn,
      recipientAddress,
      sourceMode,
      destinationMode: sourceMode
    },
    requestKey,
    quote,
    quoteKey,
    preparing,
    sequence: publicSwap?.sequence ?? { current: 0 },
    onPreparing: preparingNext => {
      if (!getState().recoveringApproval) patch({ preparing: preparingNext })
    },
    onError,
    onApprovalSubmitted,
    onReady: ({ restoredQuote, reuseApprovedQuote }) => {
      if (!requestKey) return
      patch({
        approvalRecoveryKey: requestKey,
        approvalError: null,
        recoveringApproval: true,
        viewStep: 'approval-pending',
        ...(restoredQuote &&
          tokenOut && {
            quote: restoredQuote,
            quoteKey: requestKey,
            amountOut: formatBaseUnitDecimalAmount(restoredQuote.estimatedOut, tokenOut.decimals)
          })
      })
      void review.reviewPublic(undefined, { requestKey, reuseApprovedQuote })
    }
  })

  const continueAfterApproval = () => {
    const state = getState()
    if (state.approvalFailed || state.combinedProgress?.status === 'approval-failed') return
    if (!state.recoveringApproval && state.combinedProgress) return resumeCombined()
    if (!state.recoveringApproval) return continueApproval()
    if (!state.approvalRecoveryKey || state.preparing || state.quoting) return
    return review.reviewPublic(undefined, {
      requestKey: state.approvalRecoveryKey,
      reuseApprovedQuote: false
    })
  }

  return {
    continueAfterApproval,
    canContinue: Boolean(requestKey && (!recovering || requestKey === recoveryKey))
  }
}
