import { portfolioChainRefreshAt } from './refresh-policy'
import type { PortfolioChainView, PortfolioReadModel } from './portfolio-types'

export function hasPortfolioBalanceRefreshIssue(chains: readonly PortfolioChainView[]): boolean {
  return chains.some(
    chain =>
      chain.status === 'error' ||
      chain.errorCodes.length > 0 ||
      (chain.chain.family !== 'zcash' && chain.status === 'loading' && chain.assets.length === 0)
  )
}

export function needsPortfolioBalanceRecovery(
  model: PortfolioReadModel | null,
  status: 'loading' | 'ready' | 'error'
): boolean {
  return (
    status === 'error' ||
    (model !== null &&
      hasPortfolioBalanceRefreshIssue(model.chains) &&
      model.chains.some(chain => portfolioChainRefreshAt(chain) <= Date.now()))
  )
}

export function isPortfolioModelForScope(
  model: PortfolioReadModel | null,
  walletId: string | null,
  accountId: string | null
): model is PortfolioReadModel {
  return model?.scope.keyDomainId === walletId && model.scope.accountId === accountId
}
