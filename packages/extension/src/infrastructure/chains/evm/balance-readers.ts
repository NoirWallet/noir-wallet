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
  readonly evmRpc: (config: EvmNetworkConfig) => EvmPortfolioCoordinatorOptions['rpc']
  readonly identityReaders: Omit<
    EvmPortfolioCoordinatorOptions,
    'storageRepository' | 'cacheRepository' | 'chains' | 'assets' | 'canCommit' | 'chainId' | 'rpc'
  >
}

export function evmBalanceReader(
  chain: ChainDefinition,
  context: EvmBalanceContext
): BalanceReader {
  const [config, duplicate] = context.evmNetworks.filter(
    config => parseChainId(config.chainId).id === chain.id
  )
  if (!config) throw new Error(`Missing matching balance source for ${chain.id}`)
  if (duplicate) throw new Error(`Duplicate balance sources for ${chain.id}`)
  const portfolio = new EvmPortfolioCoordinator({
    ...context.common,
    chainId: chain.id,
    rpc: context.evmRpc(config),
    ...context.identityReaders
  })
  return {
    supportsTokenDiscovery: true,
    readCachedActiveSource: () => portfolio.readCachedActiveSource(),
    refreshActiveSource: options =>
      portfolio.refreshActiveSource(options.trackBlockHeight?.(chain.id))
  }
}
