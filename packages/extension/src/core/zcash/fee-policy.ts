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

export function resolveReviewedPayment(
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
    current.payment.feeTier !== payment.feeTier ||
    current.payment.marginalFeeZats !== payment.marginalFeeZats ||
    current.payment.nu8?.quoteId !== payment.nu8?.quoteId ||
    refreshed.nu8?.intent !== payment.nu8?.intent ||
    refreshed.nu8?.sourceAddress !== payment.nu8?.sourceAddress ||
    refreshed.nu8?.max !== payment.nu8?.max ||
    refreshed.nu8?.feeZats !== payment.nu8?.feeZats
  )
    return null
  if (!('feeQuote' in refreshed)) {
    return !feeQuote && refreshed.nu8.quoteId === payment.nu8?.quoteId ? payment : null
  }
  if (
    !feeQuote ||
    refreshed.feeQuote.expiresAt <= now ||
    refreshed.feeQuote.standardMarginalFeeZats !== feeQuote.standardMarginalFeeZats ||
    refreshed.marginalFeeZats !== String(payment.marginalFeeZats)
  )
    return null
  if (refreshed.feeQuote.id === feeQuote.id && feeQuote.expiresAt > now) return payment
  return {
    ...payment,
    feeQuoteId: refreshed.feeQuote.id,
    ...(refreshed.nu8 && { nu8: refreshed.nu8 })
  }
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
