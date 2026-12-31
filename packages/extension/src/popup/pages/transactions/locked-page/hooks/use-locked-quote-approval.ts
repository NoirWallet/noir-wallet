import { useEffect, useRef } from 'react'
import { useTranslation } from '@/i18n'
import {
  useApprovalRestore,
  useSwapApprovalContinuation
} from '@/popup/hooks/useSwapApprovalContinuation'
import { swapApprovalContinuationClient } from '@/services/swap/swap-approval-continuation-client'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'

type LockedFlow = ReturnType<typeof useLockedQuoteFlow>

export function useLockedQuoteApproval(
  flow: LockedFlow,
  options: { readonly purpose?: 'public-private-send' } = {}
) {
  const { t } = useTranslation()
  const { walletId, accountId, currentNetwork, patch } = flow
  const {
    viewStep,
    submittedApproval,
    quote,
    quoteKey,
    tokenIn,
    tokenOut,
    amountIn,
    recipientAddress,
    combinedProgress
  } = flow.state
  const { restore, restoredId } = useApprovalRestore(
    currentNetwork,
    walletId,
    accountId,
    options.purpose ?? 'transfer',
    patch
  )
  const preparing = useRef(false)

  useEffect(() => {
    if (!restore || restoredId.current === restore.record.transactionId) return
    if (flow.swap.areTokensLoading || flow.swap.destinationTokensLoading) return
    const restored = flow.swap.restoreSelection({
      sourceMode: restore.record.sourceMode,
      sourceAssetId: restore.record.sourceAssetId,
      destinationAssetId: restore.record.destinationAssetId,
      amountIn: restore.record.amountIn,
      recipientAddress: restore.record.recipientAddress
    })
    if (!restored) {
      const source = flow.swap.sourceTokens.find(
        token => token.assetId === restore.record.sourceAssetId
      )
      const destination = flow.swap.destinationTokens.find(
        token => token.assetId === restore.record.destinationAssetId
      )
      if (!source || !destination) {
        patch({ quoteError: t('swap.restoreChanged') })
        return
      }
      flow.swap.selectTokenIn(source, false)
      flow.swap.selectTokenOutForFlow(destination)
      flow.swap.updateAmountIn(restore.record.amountIn)
      flow.swap.setRecipientAddress(restore.record.recipientAddress)
    }
    restoredId.current = restore.record.transactionId
    patch({
      submittedApproval: restore.submittedApproval,
      amountIn: restore.record.amountIn,
      recipientAddress: restore.record.recipientAddress,
      viewStep: 'approval-pending'
    })
  }, [flow.swap, patch, restore, t])

  const continueAfterApproval = useSwapApprovalContinuation({
    phase: viewStep,
    approval: submittedApproval,
    continuation: restore?.record,
    walletId,
    accountId,
    intent: {
      sourceAssetId: tokenIn?.assetId,
      destinationAssetId: tokenOut?.assetId,
      amountIn,
      recipientAddress,
      sourceMode: flow.sourceMode,
      destinationMode: flow.destinationMode
    },
    requestKey: flow.liveQuoteRequest?.key,
    quote,
    quoteKey,
    preparing,
    sequence: flow.sequence,
    onPreparing: preparingNext => {
      if (!flow.readState().recoveringApproval) patch({ preparing: preparingNext })
    },
    onError: error => patch({ approvalError: error?.message ?? null }),
    onApprovalSubmitted: approval => patch({ submittedApproval: approval }),
    onReady: ({ restoredQuote, reuseApprovedQuote }) => {
      if (!reuseApprovedQuote) patch({ quote: null, quoteKey: null })
      if (restoredQuote && tokenOut) {
        patch({
          quote: restoredQuote,
          quoteKey: flow.liveQuoteRequest?.key ?? null,
          amountOut: formatBaseUnitDecimalAmount(restoredQuote.estimatedOut, tokenOut.decimals)
        })
      }
      patch({
        submittedApproval: null,
        preparing: false,
        recoveringApproval: true,
        viewStep: 'input'
      })
      void flow.review().finally(() => patch({ recoveringApproval: false }))
    }
  })

  const approvalId = combinedProgress?.approvalId
  const pending =
    combinedProgress?.status === 'approving' || combinedProgress?.status === 'submitting'

  useEffect(() => {
    if (!approvalId || !pending) return
    let active = true
    let timer: number | undefined
    const read = async () => {
      const progress = await swapApprovalContinuationClient
        .getCombined(approvalId)
        .catch(() => null)
      if (!active) return
      if (progress) patch({ combinedProgress: progress })
      if (!progress || progress.status === 'approving' || progress.status === 'submitting') {
        timer = window.setTimeout(read, 1_000)
      }
    }
    void read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [approvalId, patch, pending])

  useEffect(() => {
    if (combinedProgress?.status !== 'broadcast') return
    flow.navigateToResult({
      txHash: combinedProgress.swapHash,
      transactionId: combinedProgress.swapId
    })
    patch({ combinedProgress: null })
  }, [combinedProgress, flow, patch])

  return { continueAfterApproval }
}
