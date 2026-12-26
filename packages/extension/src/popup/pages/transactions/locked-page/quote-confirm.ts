import { safeBig } from '@/lib/big'
import type { LockedQuoteViewStep } from '@/popup/pages/transactions/locked-page/store'

export function lockedQuoteReviewId(
  review: { readonly quoteHandle: string; readonly executionId: string } | null
): string | null {
  return review ? JSON.stringify([review.quoteHandle, review.executionId]) : null
}

export function canConfirmLockedQuoteReview(input: {
  readonly viewStep: LockedQuoteViewStep
  readonly preparing: boolean
  readonly sending: boolean
  readonly quoteHandle: string | null
  readonly reviewQuoteHandle: string | null
  readonly quoteKey: string | null
  readonly requestKey: string | null
  readonly quoteFresh: boolean
  readonly quoteAccepted: boolean
}): boolean {
  return (
    input.viewStep === 'review' &&
    !input.preparing &&
    !input.sending &&
    Boolean(input.quoteHandle) &&
    input.quoteHandle === input.reviewQuoteHandle &&
    Boolean(input.requestKey) &&
    input.quoteKey === input.requestKey &&
    input.quoteFresh &&
    input.quoteAccepted
  )
}

/** Exact-output quotes debit the quoted source amount, not the entered receive amount. */
export function lockedQuoteAmountInsufficient(input: {
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly amountIn: string
  readonly spendable: string
  readonly quoteReady: boolean
  readonly quoteAmountInRaw?: string | null
  readonly availableRaw?: string | null
}): boolean {
  if (input.swapType === 'EXACT_OUTPUT') {
    if (
      !input.quoteReady ||
      !input.quoteAmountInRaw ||
      !/^(?:0|[1-9][0-9]*)$/.test(input.quoteAmountInRaw) ||
      !input.availableRaw ||
      !/^(?:0|[1-9][0-9]*)$/.test(input.availableRaw)
    ) {
      return false
    }
    return BigInt(input.quoteAmountInRaw) > BigInt(input.availableRaw)
  }
  return (
    Boolean(input.amountIn) &&
    safeBig(input.amountIn).gt(0) &&
    safeBig(input.amountIn).gt(input.spendable || '0')
  )
}
