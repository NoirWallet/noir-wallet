import { useMemo, useSyncExternalStore } from 'react'
import { useTranslation } from '@/i18n'
import { SwapApprovalSubmittedView } from '@/popup/components/transaction/SwapApprovalSubmittedView'
import { SwapStatusDisplay } from '@/popup/components/swap/SwapStatus'
import { homeActivityPath } from '@/lib/wallet-entry'
import { getChainFromAssetId } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { createSwapSubmissionProgress } from '@/services/swap/submission-progress'
import { useSwapAccount, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'
import { presentSwapApproval, presentSwapReviewDetails } from '../utils/swap-view-model'

export function SwapPending({ actions }: { readonly actions: SwapInteractions }) {
  const { t } = useTranslation()
  const { goBack, navigate } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const state = useSwapWorkflowState()
  const submitting = state.viewStep === 'review' && state.submittingSwap
  const signing = submitting ? state.signingReview : null
  const { walletId, accountId } = useSwapAccount()
  const recipientType = state.nativeReview?.recipientType
  const progress = useMemo(
    () => createSwapSubmissionProgress({ signing, recipientType, walletId, accountId }),
    [signing, recipientType, walletId, accountId]
  )
  const steps = useSyncExternalStore(progress.subscribe, progress.getSnapshot)
  const activityDomain = state.domain === 'shield' ? 'shield' : state.domain
  const combined = state.combinedProgress
  const broadcast = combined?.status === 'broadcast' ? combined : null

  if (!submitting && state.submittedApproval?.awaitingHardwareSignature && state.tokenIn) {
    return (
      <SwapApprovalSubmittedView
        approval={state.submittedApproval}
        token={state.tokenIn}
        network={currentNetwork}
        isSend={false}
        error={state.approvalError}
        loading={state.preparing}
        disabled={state.preparing}
        awaitingHardwareSignature
        onContinue={actions.continueApproval}
        onOpenActivity={() =>
          navigate(homeActivityPath(activityDomain, state.submittedApproval!.graph.root.id))
        }
      />
    )
  }

  if (state.tokenIn && state.tokenOut) {
    const disabled = state.preparing || !actions.canContinueApproval
    const beforeSubmission = () => {
      if (submitting) return { kind: 'submitting' as const }
      if (broadcast) return undefined
      if (state.approvalFailed || combined?.status === 'approval-failed') {
        return {
          kind: 'approval-failed' as const,
          error:
            (combined?.status === 'approval-failed' ? combined.message : state.approvalError) ??
            t('swap.approveAgain'),
          onEdit: actions.cancelReview
        }
      }
      if (state.approvalError) {
        return {
          kind: 'retry' as const,
          error: state.approvalError,
          onEdit: actions.cancelReview,
          onRetry: actions.continueApproval,
          disabled: disabled || (state.recoveringApproval && (state.quoting || state.insufficient))
        }
      }
      if (combined?.status === 'review-required' && !combined.reason && !state.recoveringApproval) {
        return {
          kind: 'review-required' as const,
          error: combined.message ?? t('swap.checkDetails'),
          continueDisabled: disabled,
          onContinue: actions.continueApproval
        }
      }
      return { kind: 'submitting' as const }
    }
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
        router={state.quote?.router ?? state.review?.router}
        signedOrder={progress.signedOrder}
        internalDestination={progress.internalDestination}
        initialProgressSteps={steps}
        reviewDetails={presentSwapReviewDetails(state)}
        approvalProgress={presentSwapApproval(state)}
        beforeSubmission={beforeSubmission()}
        onClose={
          combined?.status === 'approving' || combined?.status === 'submitting'
            ? goBack
            : actions.cancelReview
        }
        onViewActivity={() => navigate(homeActivityPath(activityDomain, broadcast?.swapId))}
      />
    )
  }

  return null
}
