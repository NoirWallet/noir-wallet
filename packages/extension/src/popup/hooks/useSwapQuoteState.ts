import { useCallback, useRef, useState } from 'react'
import type { RheaSwapToken } from '@/services/swap/rhea'
import type { PreparedQuoteDepositTransfer } from '@/services/swap/quote-deposit-transfer-client'
import type { PendingRheaEvmAfterApproval } from '@/services/swap/rhea/rhea-review'
import type { RheaExecutionReview } from '@/services/swap/rhea/rhea-swap-client'
import type { SubmittedSwapApproval } from '@/popup/hooks/useSwapApprovalContinuation'
import type { CombinedEvmSwapProgress } from '@/core/swap/swap-approval-types'

import type { QuoteState } from './useRheaSwapQuote'

export type QuoteViewStep = 'input' | 'review' | 'approval-pending'

export interface SwapQuoteState<Step extends string = QuoteViewStep> extends QuoteState {
  viewStep: Step
  tokenIn: RheaSwapToken | null
  tokenOut: RheaSwapToken | null
  amountIn: string
  recipientAddress: string
  refundAddress: string
  preparing: boolean
  sending: boolean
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
}

export const initialQuoteState: SwapQuoteState = {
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

export function useSwapQuoteState() {
  const [state, setState] = useState(initialQuoteState)
  const latest = useRef(initialQuoteState)
  const readState = useCallback(() => latest.current, [])
  const patch = useCallback((partial: Partial<SwapQuoteState>) => {
    const current = latest.current
    const keys = Object.keys(partial) as (keyof SwapQuoteState)[]
    if (keys.every(key => current[key] === partial[key])) return
    const next = { ...current, ...partial }
    latest.current = next
    setState(next)
  }, [])
  const reset = useCallback(() => patch(initialQuoteState), [patch])
  return { state, readState, patch, reset }
}
