import { isAmountDraft, parseDisplayUnitAmount } from '@/lib/number-format'

export const SLIPPAGE_PERCENT_DECIMALS = 2
const BASIS_POINTS_PER_PERCENT = 10 ** SLIPPAGE_PERCENT_DECIMALS
export const MAX_SWAP_SLIPPAGE_BPS = 5_000
const MAX_SHIELD_SLIPPAGE_BPS = 10_000

export function slippageBpsToPercent(basisPoints: number): number {
  return basisPoints / BASIS_POINTS_PER_PERCENT
}

export function getSlippageLimitBps(mode: 'swap' | 'shield'): number {
  return mode === 'shield' ? MAX_SHIELD_SLIPPAGE_BPS : MAX_SWAP_SLIPPAGE_BPS
}

export function parseSlippageDraftBps(draft: string, limitBps: number): number | null {
  if (!draft || draft.endsWith('.') || !isAmountDraft(draft, SLIPPAGE_PERCENT_DECIMALS)) {
    return null
  }
  const basisPoints = Number(parseDisplayUnitAmount(draft, SLIPPAGE_PERCENT_DECIMALS))
  return basisPoints <= limitBps ? basisPoints : null
}
