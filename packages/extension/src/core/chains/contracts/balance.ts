import type { ActivityScope } from '@/core/activity'
import type { PortfolioSourceReader } from '@/core/portfolio/portfolio-source'

export interface BalanceReader extends PortfolioSourceReader {
  readonly refreshInvalidatedSource?: NonNullable<PortfolioSourceReader['refreshActiveSource']>
  readonly invalidateLocal?: (scope: ActivityScope) => Promise<void>
  readonly supportsTokenDiscovery?: boolean
}
