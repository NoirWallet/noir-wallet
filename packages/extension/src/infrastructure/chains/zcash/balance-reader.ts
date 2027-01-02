import type { ActivityScope } from '@/core/activity'
import type { BalanceReader } from '@/core/chains/contracts/balance'
import {
  getZcashChainId,
  type AddressGatedChainRegistry,
  type AssetRegistry
} from '@/core/chains/registry'
import type { Network } from '@/types'
import { readZcashPortfolioSource, type ReadZcashPortfolioInput } from './index'
import type { BalanceReaderFactory } from '../readers'

type ReadZcashBalanceState = (
  scope: ActivityScope
) => Omit<ReadZcashPortfolioInput, 'chainId' | 'chainAccount' | 'chains' | 'assets'>

export function createZcashBalanceReaderFactory(
  network: Network,
  readState: ReadZcashBalanceState,
  invalidateLocal?: BalanceReader['invalidateLocal']
): BalanceReaderFactory {
  return (chain, context) => {
    if (chain.id !== getZcashChainId(network)) {
      throw new Error(`Missing matching balance source for ${chain.id}`)
    }
    return zcashBalanceReader(context, readState, invalidateLocal)
  }
}

export function zcashBalanceReader(
  common: { readonly chains: AddressGatedChainRegistry; readonly assets: AssetRegistry },
  readState: ReadZcashBalanceState,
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
