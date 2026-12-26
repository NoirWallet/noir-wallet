import type { RheaSwapQuoteView } from '@/services/swap/rhea'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { EvmTransferExecutionMode } from '@/infrastructure/keyring/evm-transfer-signing'

export interface SwapApprovalContinuation {
  readonly transactionId: string
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
  readonly chainId: string
  readonly token: string
  readonly spender: string
  readonly owner: string
  readonly amountRaw: string
  readonly sourceAssetId: string
  readonly destinationAssetId: string
  readonly amountIn: string
  readonly recipientAddress: string
  readonly sourceMode: 'main' | 'private'
  readonly destinationMode: 'main' | 'private'
  readonly customRecipient: boolean
  readonly purpose?: 'public-private-send'
  readonly quoteHandle?: string
  readonly quoteRequestKey?: string
  readonly createdAt: number
}

export type SwapApprovalContinuationInput = Omit<SwapApprovalContinuation, 'createdAt'>
export type SwapApprovalContinuationResult =
  | { readonly status: 'pending' }
  | {
      readonly status: 'ready'
      readonly approval: SwapApprovalContinuation
      readonly quote: RheaSwapQuoteView | null
    }

export type CombinedReviewReason = 'fee-cap-exceeded' | 'quote-expired' | 'minimum-return-not-met'

export type CombinedEvmSwapProgress = {
  readonly approvalId: string
  readonly approvalHash?: string
} & (
  | { readonly status: 'approving' | 'submitting' }
  | { readonly status: 'approval-failed'; readonly message?: string }
  | {
      readonly status: 'review-required'
      readonly message?: string
      readonly reason?: CombinedReviewReason
    }
  | { readonly status: 'broadcast'; readonly swapId: string; readonly swapHash: string }
)

export interface CombinedEvmSwapInput {
  readonly approvalId: string
  readonly approvalFingerprint: string
  readonly binding: RheaSwapTransactionBinding
  readonly executionMode?: EvmTransferExecutionMode
  readonly feeBudgetWei: string
  readonly feeSelection: EvmFeeSelection
  readonly existingTransactionId?: string
  readonly existingSegmentId?: string
  readonly gasStationBuffer?: boolean
}
