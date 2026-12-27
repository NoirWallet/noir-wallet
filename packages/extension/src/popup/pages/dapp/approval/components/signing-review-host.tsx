import { Suspense, type ReactElement } from 'react'
import { inlineApprovalFor } from '@/popup/components/hardware/inline-approval'
import type { SigningSummaryReviewProps } from '@/popup/components/signing/SigningSummaryReview'
import { Skeleton } from '@/popup/components/ui/skeleton'
import type { useScope } from '../hooks/use-scope'
import type { useDecision } from '../hooks/use-decision'

export function SigningReviewHost({
  review,
  scope: { accountNetworksLoading, storageV2Account: account, currentNetwork },
  requestId,
  decision: { setInlineSigningActive, handleDecision }
}: {
  readonly review: ReactElement<SigningSummaryReviewProps>
  readonly scope: ReturnType<typeof useScope>
  readonly requestId: string | null
  readonly decision: ReturnType<typeof useDecision>
}) {
  const loading = (
    <div className="flex h-full items-center p-5">
      <Skeleton className="h-48 w-full" />
    </div>
  )
  if (accountNetworksLoading && account === null) return loading
  const DeviceApproval = inlineApprovalFor(account?.walletSource)
  if (requestId && account && DeviceApproval) {
    return (
      <Suspense fallback={loading}>
        <DeviceApproval
          review={review.props}
          walletId={account.walletId}
          network={currentNetwork === 'testnet' ? 'testnet' : 'mainnet'}
          requestId={requestId}
          onSigningChange={setInlineSigningActive}
          onApprove={() => handleDecision(true, false, { inlineSigning: true })}
          onApproveExternal={onFailure => handleDecision(true, false, { onFailure })}
          onReject={() => handleDecision(false)}
        />
      </Suspense>
    )
  }
  return review
}
