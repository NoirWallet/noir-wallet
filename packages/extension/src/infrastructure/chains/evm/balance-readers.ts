import type { EvmNetworkConfig } from '@/config/networks'
import type { BalanceReader } from '@/core/chains/contracts/balance'
import { parseChainId, type ChainDefinition } from '@/core/chains/registry'
import { EvmPortfolioCoordinator, type EvmPortfolioCoordinatorOptions } from './index'
import type { SingleChainPortfolioCoordinatorOptions } from '@/infrastructure/portfolio/single-chain-portfolio-coordinator'

export interface EvmBalanceContext {
  readonly common: Pick<
    SingleChainPortfolioCoordinatorOptions,
    'storageRepository' | 'cacheRepository' | 'chains' | 'assets' | 'canCommit' | 'isNetworkEnabled'
  >
  readonly evmNetworks: readonly EvmNetworkConfig[]
  readonly evmRpc: (
    config: EvmNetworkConfig,
    chainId: string
  ) => Pick<EvmPortfolioCoordinatorOptions, 'rpc' | 'resolvePreferredBalanceRpc'>
  readonly identityReaders: Omit<
    EvmPortfolioCoordinatorOptions,
    | 'storageRepository'
    | 'cacheRepository'
    | 'chains'
    | 'assets'
    | 'canCommit'
    | 'chainId'
    | 'rpc'
    | 'resolvePreferredBalanceRpc'
  >
}

export function evmBalanceReaders(
  chain: ChainDefinition,
  context: EvmBalanceContext
): readonly BalanceReader[] {
  return context.evmNetworks
    .filter(config => parseChainId(config.chainId).id === chain.id)
    .map(config => {
      const portfolio = new EvmPortfolioCoordinator({
        ...context.common,
        chainId: chain.id,
        ...context.evmRpc(config, chain.id),
        ...context.identityReaders
      })
      return {
        supportsTokenDiscovery: true,
        readCachedActiveSource: () => portfolio.readCachedActiveSource(),
        refreshActiveSource: options =>
          portfolio.refreshActiveSource(options.trackBlockHeight?.(chain.id))
      }
    })
}
