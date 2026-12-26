import { create } from 'zustand'
import type {
  RheaSwapQuoteView,
  RheaSwapReviewView,
  RheaSwapToken
} from '@/core/services/rhea-swap'
import type { PreparedQuoteDepositTransfer } from '@/popup/services/quote-deposit-transfer-client'
import type { PendingRheaEvmAfterApproval } from '@/popup/services/rhea-review'
import type { RheaExecutionReview } from '@/popup/services/rhea-swap-client'
import type { SubmittedSwapApproval } from '@/popup/hooks/useSwapApprovalContinuation'
import type { CombinedEvmSwapProgress } from '@/background/swap/combined-evm-swap'

export type LockedQuoteViewStep = 'input' | 'review' | 'approval-pending'

export interface LockedQuoteState {
  viewStep: LockedQuoteViewStep
  tokenIn: RheaSwapToken | null
  tokenOut: RheaSwapToken | null
  amountIn: string
  amountOut: string
  recipientAddress: string
  refundAddress: string
  quoting: boolean
  quoteError: string | null
  quote: RheaSwapQuoteView | null
  quoteKey: string | null
  review: RheaSwapReviewView | null
  preparing: boolean
  sending: boolean
  preparationError: string | null
  preparedTransfer: PreparedQuoteDepositTransfer | null
  pendingApproval: PendingRheaEvmAfterApproval | null
  signingReview: RheaExecutionReview | null
  submittedApproval: SubmittedSwapApproval | null
  approvalError: string | null
  combinedProgress: CombinedEvmSwapProgress | null
  combinedNetworkName: string | null
  recoveringApproval: boolean
  insufficient: boolean
  canGetQuote: boolean
  spendableBalance: string
  depositAddress: string
}

const initialState: LockedQuoteState = {
  viewStep: 'input',
  tokenIn: null,
  tokenOut: null,
  amountIn: '',
  amountOut: '',
  recipientAddress: '',
  refundAddress: '',
  quoting: false,
  quoteError: null,
  quote: null,
  quoteKey: null,
  review: null,
  preparing: false,
  sending: false,
  preparationError: null,
  preparedTransfer: null,
  pendingApproval: null,
  signingReview: null,
  submittedApproval: null,
  approvalError: null,
  combinedProgress: null,
  combinedNetworkName: null,
  recoveringApproval: false,
  insufficient: false,
  canGetQuote: false,
  spendableBalance: '0',
  depositAddress: ''
}

interface LockedQuoteStore extends LockedQuoteState {
  patch: (partial: Partial<LockedQuoteState>) => void
  reset: () => void
}

export const useLockedQuoteStore = create<LockedQuoteStore>(set => ({
  ...initialState,
  patch: partial =>
    set(current => {
      for (const key of Object.keys(partial) as (keyof LockedQuoteState)[]) {
        if (current[key] !== partial[key]) return partial
      }
      return current
    }),
  reset: () => set(initialState)
}))
