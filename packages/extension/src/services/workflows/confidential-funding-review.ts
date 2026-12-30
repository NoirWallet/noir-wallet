import { runWalletConfirm } from '@/services/hardware/wallet-signing'
import type {
  ConfidentialFundingPreview,
  ConfidentialFundingPlan,
  ConfidentialFundingReview
} from '@/services/shield/funding/model'
import {
  confidentialFundingClient,
  type PrepareConfidentialFundingRequest
} from '@/services/shield/funding/client'
import {
  buildShieldMoveRequest,
  matchesFixedShieldFundsRecipient
} from '@/services/shield/funds-route'
import {
  canOpenShieldActivity,
  hasShieldTransferStarted,
  isUnsignedShieldTerminal,
  matchesExternalShieldWithdrawReview,
  matchesShieldReview,
  type ShieldFundingAsset
} from '@/services/shield/transfer'
import type { QuoteReviewCandidate, QuoteTerms } from '@/services/swap/quote-review'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'

export function confidentialQuoteTerms(
  quote: ConfidentialFundingPreview | ConfidentialFundingReview
): QuoteTerms {
  return 'planId' in quote
    ? {
        expected: quote.expectedOutputRaw,
        minimum: quote.minimumOutputRaw,
        appFeeBps: quote.quoteAppFeeBps,
        withdrawFee: quote.quoteWithdrawFeeRaw
      }
    : {
        expected: quote.amountOutRaw,
        minimum: quote.minimumOutputRaw,
        appFeeBps: quote.appFeeBps
      }
}

export function acceptConfidentialFundingReview(
  review: ConfidentialFundingReview,
  isCurrent: boolean,
  validate?: (review: ConfidentialFundingReview) => string | undefined,
  stage?: (candidate: QuoteReviewCandidate) => boolean
) {
  if (!isCurrent) {
    if (review.phase === 'prepared')
      void confidentialFundingClient.cancel(review.planId).catch(() => {})
    return
  }
  if (review.phase === 'prepared') {
    const failure = validate?.(review)
    if (failure !== undefined) {
      void confidentialFundingClient.cancel(review.planId).catch(() => {})
      throw new Error(failure)
    }
    if (
      stage &&
      !stage({
        id: JSON.stringify([review.planId, review.payloadFingerprint]),
        terms: confidentialQuoteTerms(review),
        expiresAt: review.expiresAt
      })
    ) {
      void confidentialFundingClient.cancel(review.planId).catch(() => {})
      return
    }
  }
  return review
}

type ShieldMoveRoute = Parameters<typeof buildShieldMoveRequest>[0] & {
  sourceAddress: string
  targetAddress: string
}

export async function prepareShieldMoveReview(
  route: ShieldMoveRoute,
  attempt: {
    dedupKey: string
    isCurrent: () => boolean
    onExpired: () => void
  }
) {
  const request = buildShieldMoveRequest(route, { kind: 'review', dedupKey: attempt.dedupKey })
  const review = await confidentialFundingClient.prepare(request)
  return acceptConfidentialFundingReview(review, attempt.isCurrent(), candidate => {
    if (candidate.expiresAt <= Date.now()) {
      attempt.onExpired()
      return 'Shield review expired. Try again.'
    }
    const ownAddress =
      route.fixedDirection === 'unshield' ? route.targetAddress : route.sourceAddress
    if (
      !matchesShieldReview(candidate, request) ||
      (route.fixedDirection && !matchesFixedShieldFundsRecipient(candidate, request, ownAddress))
    )
      return 'Shield review changed. Try again.'
  })
}

export function buildConfidentialSendPending(
  review: ConfidentialFundingReview,
  draft: Readonly<{
    request: PrepareConfidentialFundingRequest
    source: ShieldFundingAsset
    destination: ShieldFundingAsset
    amount: string
    sourcePriceUsd: string | undefined
  }>
) {
  return {
    ...draft,
    review,
    amount:
      draft.request.swapType === 'EXACT_OUTPUT'
        ? formatBaseUnitDecimalAmount(review.sourceAmountRaw, draft.source.asset.metadata.decimals)
        : draft.amount
  }
}

export function matchesConfidentialSendReview(
  review: ConfidentialFundingReview,
  request: PrepareConfidentialFundingRequest,
  decimals: { source: number; destination: number }
) {
  return (
    matchesExternalShieldWithdrawReview(review, request, decimals) &&
    review.purpose === request.purpose
  )
}

export function classifyConfidentialFundingPlan(plan: ConfidentialFundingPlan) {
  if (canOpenShieldActivity(plan)) return 'started'
  if (isUnsignedShieldTerminal(plan)) return 'failed'
  return plan.phase === 'prepared' ? 'prepared' : 'pending'
}

type OpenActivity = (plan: ConfidentialFundingPlan) => void
type InspectPlan = (
  planId: string
) => Promise<ReturnType<typeof classifyConfidentialFundingPlan> | 'changed' | null>

async function routeFundingSubmission(
  plan: ConfidentialFundingPlan,
  openActivity: OpenActivity,
  inspect: InspectPlan,
  openOnNeedsAuth: boolean
) {
  if (openOnNeedsAuth ? canOpenShieldActivity(plan) : hasShieldTransferStarted(plan))
    openActivity(plan)
  else await inspect(plan.planId)
}

export async function confirmConfidentialFundingReview(input: {
  review: Pick<ConfidentialFundingReview, 'planId' | 'payloadFingerprint'>
  checkOnly: boolean
  hosted: boolean
  openOnNeedsAuth: boolean
  openActivity: OpenActivity
  inspect: InspectPlan
  canRecover?: () => boolean
}) {
  const { review, checkOnly, hosted, openOnNeedsAuth, openActivity, inspect, canRecover } = input
  try {
    if (checkOnly) return { kind: 'checked', status: await inspect(review.planId) } as const
    const plan = await runWalletConfirm(hosted, () =>
      confidentialFundingClient.confirm(review.planId, review.payloadFingerprint)
    )
    await routeFundingSubmission(plan, openActivity, inspect, openOnNeedsAuth)
  } catch (cause) {
    if (canRecover && !canRecover()) return
    try {
      return { kind: 'recovered', status: await inspect(review.planId), cause } as const
    } catch {
      return { kind: 'check-failed' } as const
    }
  }
}
