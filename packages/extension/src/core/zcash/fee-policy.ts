import { MARGINAL_FEE_ZATS, isValidMarginalFeeZats, type FeeTier } from '../../config/fee.ts'
import type { FeeQuote, QuotedFeeEstimate } from '../../config/fee'
import type { Nu8PaymentReview } from '../../types/wallet'

export type DepositEstimate =
  | (QuotedFeeEstimate & { nu8?: Nu8PaymentReview })
  | { feeZats: string; nu8: Nu8PaymentReview }

export function selectDepositFee(
  estimate: {
    feeZats: number | null
    feeQuote: FeeQuote | null
    nu8?: Nu8PaymentReview
    loading: boolean
    error: boolean
  },
  tier: FeeTier,
  now = Date.now()
) {
  const { feeZats, feeQuote, nu8, loading, error } = estimate
  const ready =
    feeZats !== null &&
    Number.isSafeInteger(feeZats) &&
    feeZats > 0 &&
    (feeQuote ? feeQuote.expiresAt > now : !!nu8) &&
    !loading &&
    !error
  const payment = {
    ...(nu8 && { nu8 }),
    ...(feeQuote && {
      marginalFeeZats: marginalFeeForTier(tier, feeQuote.standardMarginalFeeZats),
      feeQuoteId: feeQuote.id,
      feeTier: tier
    })
  }
  return { feeZats, feeQuote, payment, ready }
}

export function matchesDepositFee(
  reviewed: ReturnType<typeof selectDepositFee>,
  current: ReturnType<typeof selectDepositFee>,
  refreshed: DepositEstimate,
  now = Date.now()
) {
  const { feeQuote, payment, feeZats } = reviewed
  if (
    !reviewed.ready ||
    !current.ready ||
    current.feeZats !== feeZats ||
    refreshed.feeZats !== String(feeZats) ||
    current.payment.nu8?.quoteId !== payment.nu8?.quoteId ||
    current.feeQuote?.id !== feeQuote?.id
  )
    return false
  return 'feeQuote' in refreshed
    ? refreshed.feeQuote.id === feeQuote?.id &&
        feeQuote.expiresAt > now &&
        Boolean(refreshed.nu8) === Boolean(payment.nu8)
    : !feeQuote && refreshed.nu8.quoteId === payment.nu8?.quoteId
}

/** Typical logical action count for a 1-in/1-out shielded transfer. */
const TYPICAL_ACTIONS = 3

export function marginalFeeForTier(
  tier: FeeTier,
  standardMarginalFeeZats = MARGINAL_FEE_ZATS.standard
): number {
  if (!isValidMarginalFeeZats(standardMarginalFeeZats)) {
    throw new Error('Invalid recommended network fee')
  }
  if (tier !== 'standard' && tier !== 'fast') throw new Error('Invalid network fee tier')
  return standardMarginalFeeZats * (tier === 'fast' ? 4 : 1)
}

/** Coarse fee estimate (zatoshis) used before live estimation resolves. */
export function staticFeeFallbackZats(tier: FeeTier): number {
  return marginalFeeForTier(tier) * TYPICAL_ACTIONS
}
