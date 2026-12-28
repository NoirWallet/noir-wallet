import type { EvmNetworkConfig } from '@/config/networks'
import { parseChainId } from '@/core/chains/registry'
import { EvmPortfolioCoordinator, type EvmPortfolioCoordinatorOptions } from './index'
import type { BalanceReaderFactory } from '../readers'

interface EvmBalanceReaderOptions {
  readonly networks: readonly EvmNetworkConfig[]
  readonly createRpc: (config: EvmNetworkConfig) => EvmPortfolioCoordinatorOptions['rpc']
  readonly identityReaders: Omit<
    EvmPortfolioCoordinatorOptions,
    'storageRepository' | 'cacheRepository' | 'chains' | 'assets' | 'canCommit' | 'chainId' | 'rpc'
  >
}

export function createEvmBalanceReaderFactory({
  networks,
  createRpc,
  identityReaders
}: EvmBalanceReaderOptions): BalanceReaderFactory {
  return (chain, context) => {
    const [config, duplicate] = networks.filter(
      config => parseChainId(config.chainId).id === chain.id
    )
    if (!config) throw new Error(`Missing matching balance source for ${chain.id}`)
    if (duplicate) throw new Error(`Duplicate balance sources for ${chain.id}`)
    const portfolio = new EvmPortfolioCoordinator({
      ...context,
      chainId: chain.id,
      rpc: createRpc(config),
      ...identityReaders
    })
    return {
      supportsTokenDiscovery: true,
      readCachedActiveSource: () => portfolio.readCachedActiveSource(),
      refreshActiveSource: options =>
        portfolio.refreshActiveSource(options.trackBlockHeight?.(chain.id))
    }
  }
}
