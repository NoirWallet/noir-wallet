import type { ActivityScope } from '@/core/activity'
import type { BalanceReader } from '@/core/chains/contracts/balance'
import type { AddressGatedChainRegistry, AssetRegistry } from '@/core/chains/registry'
import { readZcashPortfolioSource, type ReadZcashPortfolioInput } from './index'

export function zcashBalanceReader(
  common: { readonly chains: AddressGatedChainRegistry; readonly assets: AssetRegistry },
  readState: (
    scope: ActivityScope
  ) => Omit<ReadZcashPortfolioInput, 'chainId' | 'chainAccount' | 'chains' | 'assets'>,
  invalidateLocal?: BalanceReader['invalidateLocal']
): BalanceReader {
  return {
    invalidateLocal,
    readCachedActiveSource: async ({ generationId, chainAccount }) => ({
      generationId,
      chainAccount,
      source: readZcashPortfolioSource({
        chains: common.chains,
        assets: common.assets,
        chainId: chainAccount.scope.chainId,
        chainAccount,
        ...readState(chainAccount.scope)
      })
    })
  }
}
