import { useTranslation } from '@/i18n'
import { SwapApprovalSubmittedView } from '@/popup/components/transaction/SwapApprovalSubmittedView'
import { SwapStatusDisplay } from '@/popup/components/swap/SwapStatus'
import { homeActivityPath } from '@/lib/wallet-entry'
import { getChainFromAssetId } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { getSwapPageActions } from '@/popup/pages/swap/swap-page-actions'

export function SwapApprovalPendingHost() {
  const { t } = useTranslation()
  const { goBack, navigate } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const state = useSwapPageStore()
  const activityDomain = state.domain === 'shield' ? 'shield' : state.domain
  const combined = state.combinedProgress
  const broadcast = combined?.status === 'broadcast' ? combined : null

  if (combined && state.tokenIn && state.tokenOut) {
    const beforeSubmission =
      combined.status === 'broadcast'
        ? undefined
        : combined.status === 'approval-failed'
          ? {
              kind: 'approval-failed' as const,
              error: combined.message ?? t('swap.approveAgain'),
              onEdit: () => getSwapPageActions().cancelReview()
            }
          : combined.status === 'review-required'
            ? {
                kind: 'review-required' as const,
                error: combined.message ?? t('swap.checkDetails'),
                continueDisabled: state.preparing,
                onContinue: () => getSwapPageActions().retryPreparation()
              }
            : state.approvalError
              ? {
                  kind: 'retry' as const,
                  error: state.approvalError,
                  onEdit: () => getSwapPageActions().cancelReview(),
                  disabled: state.preparing,
                  onRetry: () => getSwapPageActions().retryPreparation()
                }
              : { kind: 'submitting' as const }
    return (
      <SwapStatusDisplay
        network={currentNetwork}
        status={null}
        actionName="Swap"
        tokenInSymbol={state.tokenIn.symbol}
        tokenOutSymbol={formatSwapReceiveSymbol(state.tokenOut)}
        amountIn={state.amountIn}
        amountOut={state.amountOut}
        originChain={state.tokenIn.blockchain || getChainFromAssetId(state.tokenIn.assetId)}
        destinationChain={state.tokenOut.blockchain}
        originTxHash={broadcast?.swapHash}
        router={state.review?.router}
        beforeSubmission={beforeSubmission}
        onClose={broadcast ? goBack : () => getSwapPageActions().cancelReview()}
        onViewActivity={() =>
          navigate(homeActivityPath(activityDomain, broadcast?.swapId ?? combined.approvalId))
        }
      />
    )
  }

  if (state.submittedApproval && state.tokenIn) {
    return (
      <SwapApprovalSubmittedView
        approval={state.submittedApproval}
        token={state.tokenIn}
        network={currentNetwork}
        isSend={false}
        error={state.approvalError}
        loading={state.preparing}
        disabled={state.preparing}
        awaitingHardwareSignature={state.submittedApproval.awaitingHardwareSignature === true}
        onContinue={() => getSwapPageActions().continueApproval()}
        onOpenActivity={() =>
          navigate(homeActivityPath(activityDomain, state.submittedApproval!.graph.root.id))
        }
      />
    )
  }

  if (state.tokenIn && state.tokenOut) {
    return (
      <SwapStatusDisplay
        network={currentNetwork}
        status={null}
        actionName="Swap"
        tokenInSymbol={state.tokenIn.symbol}
        tokenOutSymbol={state.tokenOut.symbol}
        amountIn={state.amountIn}
        amountOut={state.amountOut}
        originChain={state.tokenIn.blockchain || getChainFromAssetId(state.tokenIn.assetId)}
        destinationChain={state.tokenOut.blockchain}
        router={state.review?.router}
        beforeSubmission={{ kind: 'submitting' }}
        onClose={() => getSwapPageActions().cancelReview()}
        onViewActivity={() => navigate(homeActivityPath(activityDomain))}
      />
    )
  }

  return null
}
