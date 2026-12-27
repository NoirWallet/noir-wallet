import type { RheaSwapQuoteView } from './rhea-quote-view'
import type { RheaSwapTransactionBinding, TransactionGraph } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { EvmTransferExecutionMode } from '@/core/chains/evm/transfer-execution-mode'

export interface SwapApprovalProgress {
  readonly chainId: string
  readonly networkName: string
  readonly transactionHash?: string
  readonly status: 'confirming' | 'confirmed' | 'failed'
}

export interface SwapReviewDetails {
  readonly senderAddress?: string
  readonly recipient?: string
  readonly privateRecipient?: boolean
  readonly fee?: { readonly value: string; readonly symbol: string; readonly label?: string }
}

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

export interface SubmittedSwapApproval {
  readonly graph: TransactionGraph
  readonly awaitingHardwareSignature?: boolean
  readonly token: string
  readonly spender: string
  readonly amountRaw: string
  readonly owner: string
  readonly executionMode: 'main' | 'private'
}

export interface SwapApprovalIntent {
  readonly sourceAssetId?: string
  readonly destinationAssetId?: string
  readonly amountIn: string
  readonly recipientAddress: string | null | undefined
  readonly sourceMode: 'main' | 'private'
  readonly destinationMode: 'main' | 'private'
}

export interface SwapApprovalReview {
  readonly restoredQuote: RheaSwapQuoteView | null
  readonly reuseApprovedQuote: boolean
}
