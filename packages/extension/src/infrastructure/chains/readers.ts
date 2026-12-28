import { isAdapterFamily, type AdapterFamily } from '@/config/multichain-feature-flags'
import type { BalanceReader } from '@/core/chains/contracts/balance'
import type { HistoryProviders, HistoryRegistration } from '@/core/chains/contracts/history'
import {
  createInitialProductChainRegistry,
  parseChainId,
  type AddressGatedChainRegistry,
  type ChainDefinition,
  type ChainFamily
} from '@/core/chains/registry'
import { defineChainCapabilities } from '@/core/chains/registry/operations'
import type { Network } from '@/types'
import {
  SingleChainPortfolioCoordinator,
  type SingleChainPortfolioCoordinatorOptions
} from '@/infrastructure/portfolio/single-chain-portfolio-coordinator'
import { bitcoinBalanceReader } from './bitcoin/balance-reader'
import { evmBalanceReaders, type EvmBalanceContext } from './evm/balance-readers'
import { zcashBalanceReader } from './zcash/balance-reader'

export interface BalanceReaderContext extends EvmBalanceContext {
  readonly bitcoin: () => Parameters<typeof bitcoinBalanceReader>[0]
  readonly zcash: Parameters<typeof zcashBalanceReader>[1]
  readonly invalidateLocal?: BalanceReader['invalidateLocal']
  readonly sources: Partial<
    Record<
      ChainFamily,
      () => Pick<SingleChainPortfolioCoordinatorOptions, 'chainId' | 'readSource'>
    >
  >
}

interface ReadOperations {
  readonly balance: (
    chain: ChainDefinition,
    context: BalanceReaderContext
  ) => readonly BalanceReader[]
  readonly supplementalCache: 'shared' | 'external' | null
}

const singleChain: ReadOperations = {
  supplementalCache: 'shared',
  balance(chain, context) {
    const source = context.sources[chain.family]?.()
    if (!source || parseChainId(source.chainId).id !== chain.id) return []
    return [
      new SingleChainPortfolioCoordinator({ ...context.common, ...source, family: chain.family })
    ]
  }
}

const readers = defineChainCapabilities('read', {
  zcash: {
    supplementalCache: null,
    balance: (_, context) => [
      zcashBalanceReader(context.common, context.zcash, context.invalidateLocal)
    ]
  },
  evm: { supplementalCache: 'external', balance: evmBalanceReaders },
  bitcoin: {
    supplementalCache: 'shared',
    balance: (_, context) => [bitcoinBalanceReader(context.bitcoin())]
  },
  solana: singleChain,
  near: singleChain
} satisfies Record<AdapterFamily, ReadOperations>)

export function registerBalanceReaders(context: BalanceReaderContext) {
  return context.common.chains.list().flatMap(chain => {
    if (!isAdapterFamily(chain.family)) return []
    return readers[chain.family]
      .balance(chain, context)
      .map(reader => ({ chainId: chain.id, reader }))
  })
}

export function registerHistoryReaders(
  chains: AddressGatedChainRegistry,
  providers: HistoryProviders
): readonly HistoryRegistration[] {
  return chains.list().flatMap(chain => {
    if (!isAdapterFamily(chain.family)) return []
    const cache = readers[chain.family].supplementalCache
    if (cache === null) return []
    const reader = providers[chain.family]?.createReader(chain)
    if (!reader) return []
    if (typeof reader.refresh !== 'function') throw new Error('Invalid activity history reader')
    if (
      cache === 'external' ? typeof reader.readCache !== 'function' : reader.readCache !== undefined
    ) {
      throw new Error('Activity history cache ownership does not match the registered reader')
    }
    return [{ chain, reader }]
  })
}

export function sharedHistoryChainIds(network: Network): ReadonlySet<string> {
  return new Set(
    createInitialProductChainRegistry(network)
      .list()
      .filter(
        chain =>
          isAdapterFamily(chain.family) && readers[chain.family].supplementalCache === 'shared'
      )
      .map(chain => chain.id)
  )
}
