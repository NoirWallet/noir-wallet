import { Icon } from '@iconify/react'
import { formatSymbol } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { SwapReviewView } from './swap-review-view'
import { TransactionNotice } from '../../../components/transaction/TransactionNotice'
import { Button } from '../../../components/ui/button'
import { createSwapQuoteRefreshTarget } from '@/popup/pages/swap/model/page-model'
import { readSwapPageRefs, readSwapPageView, setSwapPageState } from '../swap-page-store'
import type { SwapPageSources } from '../types'

export function SwapReviewResume({ actions }: SwapPageSources) {
  const {
    crossChainSendRequested,
    liveQuoteRequest,
    resolvedRecipientAddress,
    swap,
    transferPreparationError,
    viewStep
  } = readSwapPageView()
  const { handleReturnToInput, resumingApprovalReview } = actions
  const { reviewAfterQuoteRefresh } = readSwapPageRefs()
  if (viewStep === 'input' && resumingApprovalReview) {
    const message = swap.quoteError || transferPreparationError
    const retryPreparation = () => {
      if (!liveQuoteRequest) return
      reviewAfterQuoteRefresh.current = createSwapQuoteRefreshTarget(liveQuoteRequest)
      setSwapPageState({ transferPreparationError: null })
      swap.setQuoteError(null)
      setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
    }
    if (!crossChainSendRequested && swap.tokenIn && swap.tokenOut) {
      return (
        <SwapReviewView
          tokenIn={swap.tokenIn}
          tokenOut={swap.tokenOut}
          amountIn={swap.amountIn}
          amountOut={swap.amountOut}
          fromFiat={swap.fromFiat}
          toFiat={swap.toFiat}
          recipient={resolvedRecipientAddress ?? ''}
          minAmountOut="0"
          priceImpact={undefined}
          slippage={swap.slippage}
          quoteRefreshing
          isLoading={!message}
          feeUnavailable
          onRefreshQuote={retryPreparation}
          onConfirm={() => {}}
          onCancel={handleReturnToInput}
          preparationError={message}
          onRetryPreparation={retryPreparation}
          actionStatus={
            <p role="status" className="mb-3 text-center text-xs text-muted">
              Approval confirmed · Step 2 of 2
            </p>
          }
        />
      )
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col px-5 pt-6">
        <p className="text-sm font-medium">{crossChainSendRequested ? 'Send' : 'Step 2 · Swap'}</p>
        <p className="mt-3 text-sm text-muted">
          {swap.tokenIn && swap.tokenOut
            ? `${swap.amountIn} ${formatSymbol(swap.tokenIn.symbol)} → ${formatSwapReceiveSymbol(swap.tokenOut)}`
            : crossChainSendRequested
              ? 'Refreshing send quote'
              : 'Refreshing swap quote'}
        </p>
        {message ? (
          <TransactionNotice message={message} onRetry={retryPreparation} className="mt-5" />
        ) : (
          <p role="status" className="mt-5 inline-flex items-center gap-2 text-sm text-muted">
            <Icon icon="lucide:loader-circle" width={16} className="animate-spin" />
            Refreshing quote
          </p>
        )}
        <div className="page-footer mt-auto">
          <Button
            variant="secondary"
            size="wallet"
            className="w-full"
            onClick={handleReturnToInput}
          >
            {crossChainSendRequested ? 'Back to Send' : 'Back to Swap'}
          </Button>
        </div>
      </div>
    )
  }
  return null
}
