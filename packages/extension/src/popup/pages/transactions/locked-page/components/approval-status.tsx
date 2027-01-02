import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { SwapApprovalSubmittedView } from '@/popup/components/transaction/SwapApprovalSubmittedView'
import { SwapStatusDisplay } from '@/popup/components/swap/SwapStatus'
import { homeActivityPath } from '@/lib/wallet-entry'
import { getChainFromAssetId } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import type { useLockedQuoteFlow } from '../hooks/use-locked-quote-flow'

type QuoteState = ReturnType<typeof useLockedQuoteFlow>['state']

export function showsLockedQuoteApproval(state: QuoteState, showSubmitting = false) {
  return (
    state.viewStep === 'approval-pending' &&
    Boolean(
      state.tokenIn &&
      (state.submittedApproval || (state.tokenOut && (state.combinedProgress || showSubmitting)))
    )
  )
}

export function LockedQuoteApprovalStatus({
  state,
  title,
  amountIn = state.amountIn,
  amountOut = state.amountOut,
  showSubmitting = false,
  onClose,
  onBroadcastClose = onClose,
  onReview,
  onContinueApproval
}: {
  readonly state: QuoteState
  readonly title: string
  readonly amountIn?: string
  readonly amountOut?: string
  readonly showSubmitting?: boolean
  readonly onClose: () => void
  readonly onBroadcastClose?: () => void
  readonly onReview: () => void
  readonly onContinueApproval: () => void
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const combined = state.combinedProgress
  const broadcast = combined?.status === 'broadcast' ? combined : null

  const { tokenIn, tokenOut, submittedApproval } = state

  if (tokenIn && tokenOut && (combined || (showSubmitting && !submittedApproval))) {
    const beforeSubmission = broadcast
      ? undefined
      : combined?.status === 'approval-failed'
        ? {
            kind: 'approval-failed' as const,
            error: combined.message ?? t('swap.approveAgain'),
            onEdit: onClose
          }
        : combined?.status === 'review-required'
          ? {
              kind: 'review-required' as const,
              error: combined.message ?? t('swap.checkDetails'),
              continueDisabled: state.preparing,
              onContinue: onReview
            }
          : combined && state.approvalError
            ? {
                kind: 'retry' as const,
                error: state.approvalError,
                onEdit: onClose,
                disabled: state.preparing,
                onRetry: onContinueApproval
              }
            : { kind: 'submitting' as const }
    return (
      <div className="page-container">
        <SwapStatusDisplay
          network={currentNetwork}
          status={null}
          actionName={title}
          tokenInSymbol={tokenIn.symbol}
          tokenOutSymbol={formatSwapReceiveSymbol(tokenOut)}
          amountIn={amountIn}
          amountOut={amountOut}
          originChain={tokenIn.blockchain || getChainFromAssetId(tokenIn.assetId)}
          destinationChain={tokenOut.blockchain}
          originTxHash={broadcast?.swapHash}
          router={state.review?.router}
          beforeSubmission={beforeSubmission}
          onClose={broadcast ? onBroadcastClose : onClose}
          onViewActivity={() =>
            navigate(homeActivityPath('public', broadcast?.swapId ?? combined?.approvalId))
          }
        />
      </div>
    )
  }

  if (submittedApproval && tokenIn) {
    return (
      <div className="page-container">
        <PageHeader title={t('swap.tokenApproval')} />
        <SwapApprovalSubmittedView
          approval={submittedApproval}
          token={tokenIn}
          network={currentNetwork}
          isSend
          error={state.approvalError}
          loading={state.preparing}
          disabled={state.preparing}
          awaitingHardwareSignature={submittedApproval.awaitingHardwareSignature === true}
          onContinue={onContinueApproval}
          onOpenActivity={() =>
            navigate(homeActivityPath('public', submittedApproval.graph.root.id))
          }
        />
      </div>
    )
  }

  return null
}
