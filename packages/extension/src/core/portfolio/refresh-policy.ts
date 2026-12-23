import type { PortfolioChainView } from './portfolio-types'

export const PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS = 30_000
export const FOCUSED_BALANCE_INTERVAL_MS = 10_000
export const CONFIRMATION_CHECKS_MS = [3_000, 8_000, 15_000] as const

export function balanceRetryDelay(attempt: number): number {
  return Math.min(5_000 * 2 ** attempt, PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS)
}

export function portfolioChainRefreshAt(
  chain: PortfolioChainView,
  maxAgeMs = PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS
): number {
  if (chain.chain.family === 'zcash') return Infinity
  if (chain.status === 'error' || (chain.status === 'loading' && !chain.assets.length)) return 0
  let oldest = Infinity
  for (const asset of chain.assets) {
    if (asset.freshness !== 'fresh' || asset.updatedAt <= 0) return 0
    oldest = Math.min(oldest, asset.updatedAt)
  }
  return oldest + maxAgeMs
}
