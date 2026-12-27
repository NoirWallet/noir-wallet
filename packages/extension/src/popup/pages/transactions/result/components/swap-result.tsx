import { PageHeader } from '@/popup/components/common/PageHeader'
import { SwapStatusDisplay } from '@/popup/components/swap/SwapStatus'
import type { useActions } from '../hooks/use-actions'
import type { useScope } from '../hooks/use-scope'
import type { useSwapSync } from '../hooks/use-swap-sync'
import {
  isSwapViewActivityDisabled,
  resolveScopedReviewDetails,
  resolveSwapOriginStatus,
  resolveSwapOriginTxHash
} from '../utils/swap'

export function SwapResult({
  scope,
  swapSync,
  actions
}: {
  readonly scope: ReturnType<typeof useScope>
  readonly swapSync: ReturnType<typeof useSwapSync>
  readonly actions: ReturnType<typeof useActions>
}) {
  const data = scope.data
  if (data?.type !== 'swap') return null

  const reviewDetails = resolveScopedReviewDetails({
    data,
    currentNetwork: scope.currentNetwork,
    effectiveWalletId: scope.effectiveWalletId,
    effectiveAccountId: scope.effectiveAccountId
  })

  return (
    <div className="page-container">
      <PageHeader title={data.actionName || 'Swap'} />
      <SwapStatusDisplay
        network={scope.currentNetwork}
        portfolio={scope.resultPortfolio}
        confidentialPlan={swapSync.scopedConfidentialPlan}
        status={swapSync.progress?.swapStatus ?? null}
        tokenInSymbol={data.tokenInSymbol}
        tokenOutSymbol={data.tokenOutSymbol}
        amountIn={data.amountIn}
        amountOut={data.amountOut}
        actionName={data.actionName}
        router={data.router}
        destinationChain={data.destinationChain}
        internalDestination={swapSync.progress?.internalDestination}
        providerSettlesDestination={swapSync.progress?.providerSettlesDestination}
        destinationConfirmations={swapSync.progress?.destinationConfirmations}
        originChain={data.originChain}
        originTxHash={resolveSwapOriginTxHash({
          data,
          scopedOriginActivity: swapSync.scopedOriginActivity
        })}
        originStatus={resolveSwapOriginStatus({
          swapZcashTransaction: scope.swapZcashTransaction,
          scopedOriginActivity: swapSync.scopedOriginActivity
        })}
        originConfirmations={scope.swapZcashTransaction?.confirmations}
        signedOrder={data.signedOrder}
        fee={scope.swapZcashTransaction?.fee || data.fee}
        confidentialFunding={data.confidentialFunding}
        activityItem={swapSync.scopedOriginActivity}
        fallbackParties={scope.resultActivityView}
        reviewDetails={reviewDetails}
        approvalProgress={data.approvalProgress}
        activeAccount={scope.activeAccount}
        onResumeConfidentialFunding={actions.handleResumeConfidentialFunding}
        resumingConfidentialFunding={actions.resumingConfidentialFunding}
        orderAuthorizationRequired={Boolean(
          swapSync.pendingOrder && swapSync.orderToAuthorize === swapSync.pendingOrder
        )}
        authorizingOrder={swapSync.authorizingOrder}
        onAuthorizeOrder={actions.handleAuthorizeOrder}
        onClose={actions.handleDone}
        onViewActivity={actions.handleViewActivity}
        viewActivityDisabled={isSwapViewActivityDisabled(data)}
      />
    </div>
  )
}
