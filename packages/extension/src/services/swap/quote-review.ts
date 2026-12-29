import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/services/swap/rhea'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'

import type { NativeZecIntentsSwapReview } from '@/core/transactions/native-zec-intents-swap'

export function isCurrentRheaSwapQuote(
  quote: RheaSwapQuoteView | null,
  quoteKey: string | null | undefined,
  requestKey: string
): boolean {
  return quote !== null && quoteKey === requestKey && isRheaSwapQuoteFresh(quote)
}

export interface QuoteTerms {
  readonly sourceAmount?: string
  readonly expected?: string
  readonly minimum?: string
  readonly route?: string
  readonly appFeeBps?: number
  readonly withdrawFee?: string
}

export function rheaQuoteTerms(quote: RheaSwapQuoteView): QuoteTerms {
  return {
    expected: quote.estimatedOut,
    minimum: quote.minAmountOut,
    route: quote.router,
    ...(quote.appFeeBps !== undefined ? { appFeeBps: quote.appFeeBps } : {})
  }
}

export function lockedQuoteTerms(quote: RheaSwapQuoteView, sourceAmount: string): QuoteTerms {
  return {
    ...rheaQuoteTerms(quote),
    sourceAmount,
    appFeeBps: quote.appFeeBps ?? 0
  }
}

export function assertTransferReviewBinding(
  binding: RheaSwapTransactionBinding,
  review: RheaSwapReviewView
): void {
  if (
    binding.quoteHandle !== review.quoteHandle ||
    binding.executionId !== review.executionId ||
    binding.originAmountRaw !== review.amountIn ||
    binding.destination.expectedAmountRaw !== review.estimatedOut ||
    binding.destination.minimumAmountRaw !== review.minAmountOut ||
    !binding.destination.recipient ||
    binding.destination.recipient !== review.recipient
  ) {
    throw new Error('Transfer review does not match the prepared quote')
  }
}

export function nativeZecQuoteTerms(quote: NativeZecIntentsSwapReview): QuoteTerms {
  return {
    expected: quote.expectedOutputRaw,
    minimum: quote.minimumOutputRaw,
    appFeeBps: quote.appFeeBps
  }
}

export interface QuoteTermsChange {
  readonly field: keyof QuoteTerms
  readonly previous: string | number
  readonly current: string | number
}

const fields = ['sourceAmount', 'expected', 'minimum', 'route', 'appFeeBps', 'withdrawFee'] as const

export function compareQuoteTerms(previous: QuoteTerms, current: QuoteTerms): QuoteTermsChange[] {
  return fields.flatMap(field => {
    const before = previous[field]
    const after = current[field]
    return before !== undefined && after !== undefined && before !== after
      ? [{ field, previous: before, current: after }]
      : []
  })
}

export function quoteReviewActionLabel(changes: readonly QuoteTermsChange[]): string | undefined {
  if (!changes.length) return undefined
  return changes.every(change => change.field === 'route') ? 'Accept new route' : 'Accept new price'
}

export function quoteReviewPrimaryAction({
  confirmLabel,
  onConfirm,
  confirmDisabled = false,
  refresh,
  accept
}: {
  readonly confirmLabel: string
  readonly onConfirm: () => void
  readonly confirmDisabled?: boolean
  readonly refresh?: { readonly onClick: () => void; readonly retry?: boolean }
  readonly accept?: { readonly label: string; readonly onClick: () => void }
}): {
  confirmLabel: string
  onConfirm: () => void
  confirmDisabled: boolean
  confirmTone: 'default' | 'warning'
} {
  if (refresh) {
    return {
      confirmLabel: refresh.retry ? 'Try again' : 'Get new quote',
      onConfirm: refresh.onClick,
      confirmDisabled: false,
      confirmTone: 'default'
    }
  }
  return {
    confirmLabel: accept?.label ?? confirmLabel,
    onConfirm: accept?.onClick ?? onConfirm,
    confirmDisabled,
    confirmTone: accept ? 'warning' : 'default'
  }
}

export interface QuoteReviewCandidate {
  readonly id: string
  readonly quoteHandle?: string
  readonly terms: QuoteTerms
  readonly expiresAt: number
}

export interface QuoteReviewSession {
  readonly scope: string
  readonly baseline: QuoteTerms
  readonly indicativeQuoteHandle?: string
  readonly candidate: QuoteReviewCandidate | null
}

export function stageQuoteReview(
  session: QuoteReviewSession | null,
  scope: string,
  candidate: QuoteReviewCandidate
): QuoteReviewSession | null {
  if (session?.scope !== scope) return null
  const firstBuildOfIndicativeQuote =
    session.candidate === null &&
    session.indicativeQuoteHandle !== undefined &&
    session.indicativeQuoteHandle === candidate.quoteHandle
  // The first build establishes the executable price, not a change from an earlier review.
  const baseline = firstBuildOfIndicativeQuote
    ? { ...session.baseline, expected: candidate.terms.expected, minimum: candidate.terms.minimum }
    : session.baseline
  const unchanged = compareQuoteTerms(baseline, candidate.terms).length === 0
  return { ...session, baseline: unchanged ? candidate.terms : baseline, candidate }
}

export function canReviewQuote(
  session: QuoteReviewSession | null,
  scope: string | null,
  id: string | null,
  now = Date.now()
): session is QuoteReviewSession & { candidate: QuoteReviewCandidate } {
  return Boolean(
    session?.candidate &&
    session.scope === scope &&
    session.candidate.id === id &&
    session.candidate.expiresAt > now
  )
}

export function isQuoteReviewAccepted(
  session: QuoteReviewSession | null,
  scope: string | null,
  id: string | null,
  now = Date.now()
): boolean {
  return (
    canReviewQuote(session, scope, id, now) &&
    compareQuoteTerms(session.baseline, session.candidate.terms).length === 0
  )
}
