import { useEffect, useRef } from 'react'
import { isZecToken } from '@/core/chains/swap-token-catalog'
import { useTranslation } from '@/i18n'
import { resolveSwapApprovalDestination } from '@/services/swap/swap-page-model'
import { resolveSwapApprovalTokenPair } from '@/services/swap/swap-token-selection'
import { useSwapApprovalContinuation } from '@/popup/hooks/useSwapApprovalContinuation'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useSwapAccount, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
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
  const { walletId, accountId, activeAccount, portfolio, zcashOptions } = useSwapAccount()
  const patch = useSwapWorkflowState(state => state.patch)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const submittedApproval = useSwapWorkflowState(state => state.submittedApproval)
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
    if (!isZecToken(pair.tokenOut) && !publicSwap.receiveTargetsReady) return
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

  const continueAfterApproval = useSwapApprovalContinuation({
    phase: viewStep === 'progress' ? 'input' : viewStep,
    approval: submittedApproval,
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
    requestKey: publicSwap?.liveQuoteRequest?.key,
    quote,
    quoteKey,
    preparing,
    sequence: publicSwap?.sequence ?? { current: 0 },
    onPreparing: preparingNext => patch({ preparing: preparingNext }),
    onError: error => patch({ approvalError: error?.message ?? null }),
    onApprovalSubmitted: approval => patch({ submittedApproval: approval }),
    onReady: ({ restoredQuote }) => {
      if (restoredQuote && tokenOut) {
        patch({
          quote: restoredQuote,
          quoteKey: publicSwap?.liveQuoteRequest?.key ?? null,
          amountOut: formatBaseUnitDecimalAmount(restoredQuote.estimatedOut, tokenOut.decimals)
        })
      }
      patch({
        submittedApproval: null,
        recoveringApproval: true,
        viewStep: 'input'
      })
      void review.reviewPublic().finally(() => patch({ recoveringApproval: false }))
    }
  })

  return { continueAfterApproval }
}
