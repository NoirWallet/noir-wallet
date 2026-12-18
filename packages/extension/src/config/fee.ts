export type FeeTier = 'standard' | 'fast'

export interface FeeQuote {
  id: string
  standardMarginalFeeZats: number
  expiresAt: number
}

export interface QuotedFeeEstimate {
  feeZats: string
  marginalFeeZats: string
  feeQuote: FeeQuote
}

export const FEE_QUOTE_TTL_MS = 5 * 60_000
export const ZCASH_FEE_POLICY = {
  fallbackMarginalFeeZats: 5_000,
  standardUpliftPercent: 20,
  fastMultiplier: 4,
  fallbackActions: 3
} as const

export const MAX_QUOTED_MARGINAL_FEE_ZATS = 2_100_000_000_000_000
export const MAX_MARGINAL_FEE_ZATS = Math.floor(
  MAX_QUOTED_MARGINAL_FEE_ZATS / ZCASH_FEE_POLICY.fastMultiplier
)

export function isValidMarginalFeeZats(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_MARGINAL_FEE_ZATS
  )
}

export const DEFAULT_FEE_TIER: FeeTier = 'standard'

export const DEFAULT_EXPIRY_DELTA_BLOCKS = 120

export const FEE_TIERS = [
  { id: 'standard', etaHint: '~2 min' },
  { id: 'fast', etaHint: 'Priority' }
] as const
