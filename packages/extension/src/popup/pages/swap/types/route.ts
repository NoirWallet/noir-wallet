import type { PrivateQuotePurpose } from '@/services/swap/providers/rhea'
import type { ShieldSwapZecSourceKind } from '@/popup/pages/shield/model/swap-zec-sources'
import type { FundingSource } from '@/types/wallet'

export type SwapPageQuotePurpose = Exclude<PrivateQuotePurpose, 'private-dapp-transfer'>

export type SwapExecutionMode = 'main' | 'private'

export type SwapRouteKind =
  | 'cross-chain-withdraw'
  | 'public-private-send'
  | 'private-transfer'
  | 'cross-chain-send'
  | 'confidential-funding'
  | 'shield-swap'
  | 'wallet-swap'

export type SwapRouteIntent = {
  readonly kind: SwapRouteKind
  readonly crossChainSendRequested: boolean
  readonly requestedSourceAssetId: string | null
  readonly requestedDestinationAssetId: string | null
  readonly requestedSendDestinationChainId: string | null
  readonly requestedCrossChainRecipient: string | null
  readonly requestedCrossChainAmount: string | null
  readonly requestedCrossChainSourceMode: string | null
  readonly publicPrivacySendRequested: boolean
  readonly crossChainWithdrawRequested: boolean
  readonly privateTransferRequested: boolean
  readonly autoReviewRequested: boolean
  readonly resumeApprovalId: string | null
  readonly privateTransferRecipient: string
  readonly privateTransferAmount: string
  readonly privateDestinationRequested: boolean
  readonly privateFundingRequestId: string | null
  readonly privateFundingDestinationChain: string | null
  readonly privateFundingDestinationAsset: string | null
  readonly privateFundingMinimumRaw: string | null
  readonly privateFundingSuggestedOutputRaw: string | null
  readonly privateFundingAmount: string
  readonly isPrivateFunding: boolean
  readonly ordinarySwapRequested: boolean
  readonly lockedAssetFlowRequested: boolean
  readonly privateBalanceTransferRequested: boolean
  readonly nearBalanceWithdrawRequested: boolean
  readonly balanceAction: 'Deposit' | 'Withdraw' | null
  readonly isTransferAnalyticsFlow: boolean
  readonly transferAnalyticsKind: 'private-transfer' | 'transfer'
  readonly initialShieldSelected: boolean
  readonly initialShieldZecSource: ShieldSwapZecSourceKind
  readonly shieldZecSourceExplicit: boolean
  readonly initialFundingSource: FundingSource
  readonly maximumRequested: boolean
  readonly legacyShieldSwapRequested: boolean
}
