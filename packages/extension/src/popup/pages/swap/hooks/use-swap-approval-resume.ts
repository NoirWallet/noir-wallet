import { useEffect, useRef } from 'react'
import { useTranslation } from '@/i18n'
import {
  useApprovalRestore,
  useSwapApprovalContinuation
} from '@/popup/hooks/useSwapApprovalContinuation'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useSwapAccount, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { useSwapQuoteReview } from '@/popup/pages/swap/hooks/use-swap-quote-review'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type QuoteReview = ReturnType<typeof useSwapQuoteReview>

export function useSwapApprovalResume(publicSwap: PublicSwap | null, review: QuoteReview) {
  const { t } = useTranslation()
  const { currentNetwork, walletId, accountId } = useSwapAccount()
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
  const { restore, restoredId } = useApprovalRestore(
    currentNetwork,
    walletId,
    accountId,
    'swap',
    patch
  )
  const preparing = useRef(false)
  const sourceMode = publicSwap?.sourceMode ?? (domain === 'private' ? 'private' : 'main')

  useEffect(() => {
    if (!restore || !publicSwap || restoredId.current === restore.record.transactionId) return
    if (publicSwap.swap.areTokensLoading || publicSwap.swap.destinationTokensLoading) return
    const restored = publicSwap.swap.restoreSelection({
      sourceMode: restore.record.sourceMode,
      sourceAssetId: restore.record.sourceAssetId,
      destinationAssetId: restore.record.destinationAssetId,
      amountIn: restore.record.amountIn,
      recipientAddress: ''
    })
    if (!restored) {
      patch({ quoteError: t('swap.restoreChanged') })
      return
    }
    restoredId.current = restore.record.transactionId
    patch({
      submittedApproval: restore.submittedApproval,
      viewStep: 'approval-pending',
      domain: restore.record.sourceMode === 'private' ? 'private' : 'public'
    })
  }, [patch, publicSwap, restore, t])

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
