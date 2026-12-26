import { Suspense, type ReactElement } from 'react'
import { inlineApprovalFor } from '@/popup/components/hardware/inline-approval'
import {
  SigningSummaryReview,
  type SigningSummaryReviewProps
} from '@/popup/components/signing/SigningSummaryReview'
import { Skeleton } from '@/popup/components/ui/skeleton'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { Network } from '@/types'

export function SigningReviewHost({
  review,
  accountNetworksLoading,
  account,
  currentNetwork,
  requestId,
  onSigningChange,
  onApprove,
  onApproveExternal,
  onReject
}: {
  readonly review: ReactElement<SigningSummaryReviewProps>
  readonly accountNetworksLoading: boolean
  readonly account: AccountNetworksView | null
  readonly currentNetwork: Network
  readonly requestId: string | null
  readonly onSigningChange: (active: boolean) => void
  readonly onApprove: () => Promise<boolean>
  readonly onApproveExternal: (onFailure: (message: string) => void) => Promise<boolean>
  readonly onReject: () => Promise<boolean>
}) {
  if (accountNetworksLoading && account === null) {
    return (
      <div className="flex h-full items-center p-5">
        <Skeleton className="h-48 w-full" />
      </div>
    )
  }
  const DeviceApproval = inlineApprovalFor(account?.walletSource)
  if (requestId && account && DeviceApproval) {
    return (
      <Suspense
        fallback={
          <div className="flex h-full items-center p-5">
            <Skeleton className="h-48 w-full" />
          </div>
        }
      >
        <DeviceApproval
          review={review.props}
          walletId={account.walletId}
          network={currentNetwork === 'testnet' ? 'testnet' : 'mainnet'}
          requestId={requestId}
          onSigningChange={onSigningChange}
          onApprove={onApprove}
          onApproveExternal={onApproveExternal}
          onReject={onReject}
        />
      </Suspense>
    )
  }
  return review
}

export { SigningSummaryReview }
