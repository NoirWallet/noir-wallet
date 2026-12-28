import { isAdapterFamily, type AdapterFamily } from '@/config/multichain-feature-flags'
import { getEvmNetworkConfigs } from '@/config/networks'
import type { BalanceReader } from '@/core/chains/contracts/balance'
import type { HistoryProviders, HistoryRegistration } from '@/core/chains/contracts/history'
import {
  createInitialProductChainRegistry,
  getBitcoinChainId,
  getZcashChainId,
  parseChainId,
  type AddressGatedChainRegistry,
  type ChainDefinition
} from '@/core/chains/registry'
import { defineChainCapabilities } from '@/core/chains/registry/operations'
import type { Network } from '@/types'
import {
  SingleChainPortfolioCoordinator,
  type SingleChainPortfolioCoordinatorOptions
} from '@/infrastructure/portfolio/single-chain-portfolio-coordinator'
import { bitcoinBalanceReader } from './bitcoin/balance-reader'
import { evmBalanceReader, type EvmBalanceContext } from './evm/balance-readers'
import { zcashBalanceReader } from './zcash/balance-reader'

export interface BalanceReaderContext extends EvmBalanceContext {
  readonly network: Network
  readonly bitcoin: () => Parameters<typeof bitcoinBalanceReader>[0]
  readonly zcash: Parameters<typeof zcashBalanceReader>[1]
  readonly invalidateLocal?: BalanceReader['invalidateLocal']
  readonly sources: Readonly<
    Record<
      'solana' | 'near',
      () => Pick<SingleChainPortfolioCoordinatorOptions, 'chainId' | 'readSource'>
    >
  >
}

interface ReadOperations {
  readonly balance: (chain: ChainDefinition, context: BalanceReaderContext) => BalanceReader
  readonly supplementalCache: (chain: ChainDefinition) => 'shared' | 'external' | null
}

function singleChainBalance(
  family: keyof BalanceReaderContext['sources']
): ReadOperations['balance'] {
  return (chain, context) => {
    const source = context.sources[family]?.()
    if (!source || parseChainId(source.chainId).id !== chain.id) {
      throw new Error(`Missing matching balance source for ${chain.id}`)
    }
    if (typeof source.readSource !== 'function') {
      throw new Error(`Invalid balance source for ${chain.id}`)
    }
    return new SingleChainPortfolioCoordinator({ ...context.common, ...source, family })
  }
}

function assertBalanceNetwork(chain: ChainDefinition, sourceChainId: string): void {
  if (sourceChainId !== chain.id) {
    throw new Error(`Missing matching balance source for ${chain.id}`)
  }
}

const readers = defineChainCapabilities('read', {
  zcash: {
    supplementalCache: () => null,
    balance: (chain, context) => {
      assertBalanceNetwork(chain, getZcashChainId(context.network))
      return zcashBalanceReader(context.common, context.zcash, context.invalidateLocal)
    }
  },
  evm: {
    supplementalCache: chain =>
      getEvmNetworkConfigs(chain.network.kind === 'testnet' ? 'testnet' : 'mainnet').some(
        config => config.chainId === chain.id
      )
        ? 'external'
        : null,
    balance: evmBalanceReader
  },
  bitcoin: {
    supplementalCache: () => 'shared',
    balance: (chain, context) => {
      assertBalanceNetwork(chain, getBitcoinChainId(context.network))
      return bitcoinBalanceReader(context.bitcoin())
    }
  },
  solana: { supplementalCache: () => 'shared', balance: singleChainBalance('solana') },
  near: {
    supplementalCache: chain => (chain.network.kind === 'mainnet' ? 'shared' : null),
    balance: singleChainBalance('near')
  }
} satisfies Record<AdapterFamily, ReadOperations>)

export function registerBalanceReaders(context: BalanceReaderContext) {
  return context.common.chains.list().flatMap(chain => {
    if (!isAdapterFamily(chain.family)) return []
    return [{ chainId: chain.id, reader: readers[chain.family].balance(chain, context) }]
  })
}

export function registerHistoryReaders(
  chains: AddressGatedChainRegistry,
  providers: HistoryProviders
): readonly HistoryRegistration[] {
  return chains.list().flatMap(chain => {
    if (!isAdapterFamily(chain.family)) return []
    const cache = readers[chain.family].supplementalCache(chain)
    if (cache === null) return []
    const reader = providers[chain.family]?.createReader(chain)
    if (!reader) throw new Error(`Missing activity history reader for ${chain.id}`)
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
          isAdapterFamily(chain.family) &&
          readers[chain.family].supplementalCache(chain) === 'shared'
      )
      .map(chain => chain.id)
  )
}
