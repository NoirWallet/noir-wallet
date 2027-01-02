import type { AccountId } from '@/core/accounts/domain'
import type { ExecutionMode } from '@/core/accounts/execution-identity'
import type { ActivityItem, ActivityReadModel } from '@/core/activity'
import { resolveActivityChainId } from '@/core/activity/activity-chain'
import type { ChainId } from '@/core/chains/domain'
import { parseChainId } from '@/core/chains/registry'
import type { KeyDomainId } from '@/core/keyring/domain'
import type { PortfolioAssetView, PortfolioBalanceSnapshot } from '@/core/portfolio'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network-mode'
import { resolveProductionChains } from '@/services/account/account-networks-client'
import { getWalletActivity } from '@/services/activity/wallet-activity-client'
import { balanceTransport } from '@/services/balance/transport'

interface ChainReadScope {
  readonly chainId: ChainId
  readonly walletId: KeyDomainId
  readonly accountId: AccountId
  readonly mode: ExecutionMode
}

interface ChainReads {
  readonly balance: {
    readonly getBalance: () => Promise<PortfolioBalanceSnapshot | null>
    readonly getTokenBalances: () => Promise<readonly PortfolioBalanceSnapshot[]>
  }
  readonly activity: {
    readonly getHistory: () => Promise<ActivityReadModel | null>
    readonly getTransaction: (id: string) => Promise<ActivityItem | null>
  }
}

function balanceSnapshot({
  asset,
  balance,
  updatedAt
}: PortfolioAssetView): PortfolioBalanceSnapshot {
  return Object.freeze({ ...balance, assetId: asset.id, updatedAt })
}

export function createChainReads({
  chainId,
  walletId,
  accountId,
  mode
}: ChainReadScope): ChainReads {
  const id = parseChainId(chainId).id
  const network = DEFAULT_NETWORK
  const historyOptions = { chainIds: [id] }
  const portfolioOptions = {
    ...historyOptions,
    expectedWalletId: walletId,
    expectedAccountId: accountId
  }
  const matchesScope = (scope: ActivityReadModel['scope']) =>
    scope.keyDomainId === walletId && scope.accountId === accountId

  const isCurrentChain = () =>
    DEFAULT_NETWORK === network && resolveProductionChains().get(id) !== undefined

  const readAssets = async () => {
    if (!isCurrentChain()) return []
    const model = await balanceTransport.getPortfolio('read', portfolioOptions)
    if (!isCurrentChain() || !isPortfolioModelForScope(model, walletId, accountId)) return []
    const chain = model.chains.find(entry => entry.chain.id === id)
    return chain?.assets.filter(entry => entry.asset.chainId === id) ?? []
  }

  const getHistory = async (): Promise<ActivityReadModel | null> => {
    if (!isCurrentChain()) return null
    const model = await getWalletActivity('read', mode, historyOptions)
    if (!model || !isCurrentChain() || !matchesScope(model.scope)) return null
    const items = model.items.filter(
      item => matchesScope(item.scope) && resolveActivityChainId(item) === id
    )
    return Object.freeze({
      scope: model.scope,
      items: Object.freeze(items),
      partialItemCount: items.filter(item => item.completeness === 'partial').length,
      ...(model.hasMore === undefined ? {} : { hasMore: model.hasMore })
    })
  }

  return Object.freeze({
    balance: Object.freeze({
      getBalance: async () => {
        const native = (await readAssets()).find(entry => entry.asset.kind === 'native')
        return native ? balanceSnapshot(native) : null
      },
      getTokenBalances: async () =>
        Object.freeze(
          (await readAssets()).filter(entry => entry.asset.kind === 'token').map(balanceSnapshot)
        )
    }),
    activity: Object.freeze({
      getHistory,
      getTransaction: async (transactionId: string) => {
        if (typeof transactionId !== 'string' || !transactionId) return null
        return (await getHistory())?.items.find(item => item.id === transactionId) ?? null
      }
    })
  })
}
