import { useCallback, useRef, useState } from 'react'
import type { RheaSwapQuoteView, RheaSwapReviewView, RheaSwapToken } from '@/services/swap/rhea'
import type { PreparedQuoteDepositTransfer } from '@/services/swap/quote-deposit-transfer-client'
import type { PendingRheaEvmAfterApproval } from '@/services/swap/rhea/rhea-review'
import type { RheaExecutionReview } from '@/services/swap/rhea/rhea-swap-client'
import type { SubmittedSwapApproval } from '@/popup/hooks/useSwapApprovalContinuation'
import type { CombinedEvmSwapProgress } from '@/core/swap/swap-approval-types'

export type LockedQuoteViewStep = 'input' | 'review' | 'approval-pending'

interface LockedQuoteState {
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
  recoveringApproval: false,
  insufficient: false,
  canGetQuote: false,
  spendableBalance: '0',
  depositAddress: ''
}

export function useLockedQuoteState() {
  const [state, setState] = useState(initialState)
  const latest = useRef(initialState)
  const readState = useCallback(() => latest.current, [])
  const patch = useCallback((partial: Partial<LockedQuoteState>) => {
    const current = latest.current
    const keys = Object.keys(partial) as (keyof LockedQuoteState)[]
    if (keys.every(key => current[key] === partial[key])) return
    const next = { ...current, ...partial }
    latest.current = next
    setState(next)
  }, [])
  const reset = useCallback(() => patch(initialState), [patch])
  return { state, readState, patch, reset }
}
