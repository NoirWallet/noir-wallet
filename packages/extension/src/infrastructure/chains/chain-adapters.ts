import type { EvmNetworkConfig } from '@/config/networks'
import { ZCASH_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { resolveKeyDomain } from '@/core/accounts/application/key-source-chain-policy'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import {
  ChainAdapterRegistry,
  defineChainCapabilities,
  type AccountOperations,
  type AdapterFamily,
  type ChainAdapterScope,
  type ChainFamilyAdapter,
  type Recovery,
  type Resync,
  type Rotation
} from '@/core/chains/chain-adapter'
import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId,
  parseChainId,
  type AddressGatedChainRegistry,
  type ChainDefinition,
  type ChainFamily
} from '@/core/chains/registry'
import type { Network } from '@/types'
import type { StorageV2ReadRepository } from '@/ports/repositories'
import { projectZcashV1Activity } from '@/infrastructure/activity/zcash-v1-activity-source'
import type {
  HistoryFactories,
  HistoryRegistration
} from '@/infrastructure/activity/history-reader'
import type { ActivityScope } from '@/core/activity'
import {
  SingleChainPortfolioCoordinator,
  type SingleChainPortfolioCoordinatorOptions
} from '@/infrastructure/portfolio/single-chain-portfolio-coordinator'
import type { PortfolioSourceReader, PortfolioSourceRegistration } from '@/ports/portfolio-source'
import { EvmPortfolioCoordinator, type EvmPortfolioCoordinatorOptions } from './evm'
import {
  BitcoinDiscoveryReadError,
  BitcoinPortfolioCoordinatorError,
  type ActiveBitcoinPortfolioSource,
  type BitcoinPortfolioCoordinator
} from './bitcoin'
import { readZcashPortfolioSource, type ReadZcashPortfolioInput } from './zcash'

interface BalanceContext {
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
  readonly bitcoin: () => BitcoinReaderOptions
  readonly invalidateLocal?: BalanceReader['invalidateLocal']
  readonly sources: Partial<
    Record<
      ChainFamily,
      () => Pick<SingleChainPortfolioCoordinatorOptions, 'chainId' | 'readSource'>
    >
  >
  readonly zcash: (
    scope: ActivityScope
  ) => Omit<ReadZcashPortfolioInput, 'chainId' | 'chainAccount' | 'chains' | 'assets'>
}

type BalanceFactory = (chain: ChainDefinition, context: BalanceContext) => readonly BalanceReader[]

type Adapter = ChainFamilyAdapter<
  Omit<AccountOperations<BalanceContext>, 'balance'> & {
    readonly supplementalHistory?: 'shared' | 'external'
    readonly balance: BalanceFactory
  }
>

function singleChainAdapter(family: AdapterFamily) {
  return {
    supplementalHistory: 'shared' as const,
    balance: (chain: ChainDefinition, context: BalanceContext) => {
      const source = context.sources[family]?.()
      if (!source || parseChainId(source.chainId).id !== chain.id) return []
      return [new SingleChainPortfolioCoordinator({ ...context.common, ...source, family })]
    }
  }
}

interface BitcoinReaderOptions {
  readonly portfolio: Pick<
    BitcoinPortfolioCoordinator,
    'readCachedActiveSource' | 'refreshActiveSource'
  >
  readonly onError?: (error: unknown) => void
  readonly onSettled?: (source: ActiveBitcoinPortfolioSource | null) => void
}

export interface BalanceReader extends PortfolioSourceReader {
  readonly refreshInvalidatedSource?: NonNullable<PortfolioSourceReader['refreshActiveSource']>
  readonly invalidateLocal?: (scope: ActivityScope) => Promise<void>
  readonly supportsTokenDiscovery?: boolean
}

export function bitcoinBalanceReader({
  portfolio,
  onError,
  onSettled
}: BitcoinReaderOptions): BalanceReader {
  let background: ActiveBitcoinPortfolioSource | null = null
  const updatedAt = (source: ActiveBitcoinPortfolioSource) =>
    source.source.balances.reduce((latest, balance) => Math.max(latest, balance.updatedAt), 0)
  const readCachedActiveSource = async () => {
    const cached = await portfolio.readCachedActiveSource()
    if (
      cached &&
      background &&
      cached.generationId === background.generationId &&
      cached.chainAccount.id === background.chainAccount.id &&
      updatedAt(background) >= updatedAt(cached)
    )
      return background
    return cached
  }
  return {
    readCachedActiveSource,
    refreshInvalidatedSource: () => portfolio.refreshActiveSource({ requireNewScan: true }),
    refreshActiveSource: () => {
      void portfolio
        .refreshActiveSource()
        .then(source => {
          background = source
          onSettled?.(source)
        })
        .catch(error => onError?.(error))
      return readCachedActiveSource()
    },
    reportError: (error, chainId) => {
      const bitcoin = error instanceof BitcoinPortfolioCoordinatorError ? error : null
      const discovery = bitcoin?.cause instanceof BitcoinDiscoveryReadError ? bitcoin.cause : null
      console.error(
        '[Portfolio] Source unavailable:',
        chainId,
        ...[bitcoin?.stage, discovery?.stage].filter(Boolean),
        discovery?.cause ?? bitcoin?.cause ?? error
      )
    }
  }
}

export function zcashBalanceReader(
  common: Pick<BalanceContext['common'], 'chains' | 'assets'>,
  readState: BalanceContext['zcash'],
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

const adapters = defineChainCapabilities({
  zcash: {
    balance: (_, context) => [
      zcashBalanceReader(context.common, context.zcash, context.invalidateLocal)
    ],
    history: async (scope, options, load) => {
      const transactions = options.protocolProvider ? [] : await load(scope, options)
      return {
        transactions,
        activity: projectZcashV1Activity(transactions, scope, options.forDisplay)
      }
    },
    rotate: async ({ keyDomainId, accountId }, operation) => {
      await operation.prepare(keyDomainId, accountId)
      return operation.rotate(keyDomainId, accountId)
    },
    resync: async (scope, { recovery, birthdayHeight, schedule, resync }) => {
      if (
        recovery.network !== scope.network ||
        recovery.walletId !== scope.keyDomainId ||
        recovery.accountId !== scope.accountId
      ) {
        throw new Error('Zcash recovery scope does not match the active account')
      }
      await schedule(scope.keyDomainId, () => resync(recovery, birthdayHeight))
    }
  },
  evm: {
    supplementalHistory: 'external',
    balance: (chain, context) =>
      context.evmNetworks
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
  },
  bitcoin: {
    supplementalHistory: 'shared',
    balance: (_, context) => [bitcoinBalanceReader(context.bitcoin())]
  },
  solana: singleChainAdapter('solana'),
  near: singleChainAdapter('near')
} satisfies Record<AdapterFamily, Omit<Adapter, 'family' | 'address'>>)

export function createChainAdapters(
  network: Network,
  chains: AddressGatedChainRegistry,
  additional: readonly Adapter[] = []
) {
  return new ChainAdapterRegistry<Adapter>(network, chains, [
    ...Object.values(adapters),
    ...additional
  ])
}

export function registerBalanceReaders(
  registry: ReturnType<typeof createChainAdapters>,
  context: BalanceContext
): readonly (PortfolioSourceRegistration & { readonly reader: BalanceReader })[] {
  return registry
    .registrations()
    .flatMap(({ chain, adapter }) =>
      adapter.balance(chain, context).map(reader => ({ chainId: chain.id, reader }))
    )
}

export function registerHistoryReaders(
  registry: ReturnType<typeof createChainAdapters>,
  factories: HistoryFactories
): readonly HistoryRegistration[] {
  return registry.registrations().flatMap(({ chain, adapter }) => {
    if (!adapter.supplementalHistory) return []
    const reader = factories[chain.family]?.(chain)
    if (!reader) return []
    if ((adapter.supplementalHistory === 'external') !== Boolean(reader.readCache)) {
      throw new Error('Activity history cache ownership does not match the registered reader')
    }
    return [{ chain, reader }]
  })
}

export function sharedHistoryChainIds(network: Network): ReadonlySet<string> {
  const product = createInitialProductChainRegistry(network)
  const chains = createAddressGatedChainRegistry(
    product,
    product.list().map(chain => chain.featureFlag)
  )
  return new Set(
    createChainAdapters(network, chains)
      .registrations()
      .filter(({ adapter }) => adapter.supplementalHistory === 'shared')
      .map(({ chain }) => chain.id)
  )
}

export function resolveZcashHistory(
  network: Network,
  scope: Pick<ChainAdapterScope, 'keyDomainId' | 'accountId'>
) {
  const request = { ...scope, network, chainId: getZcashChainId(network) }
  const chains = createAddressGatedChainRegistry(createInitialProductChainRegistry(network), [
    ZCASH_CHAIN_FEATURE_FLAG
  ])
  const history = createChainAdapters(network, chains).resolve(request, 'zcash')?.adapter.history
  if (!history) throw new Error('Zcash history is unavailable')
  return history
}

interface ZcashCommandContext {
  readonly network: Network
  readonly chains: AddressGatedChainRegistry
  readonly repository: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>
  readonly isNetworkEnabled: (scope: ChainAdapterScope) => Promise<boolean>
}

export function createZcashCommands(context: ZcashCommandContext) {
  const registry = createChainAdapters(context.network, context.chains)
  const chainId = getZcashChainId(context.network)

  async function authorize<Command extends 'rotate' | 'resync'>(
    keyDomainId: string,
    accountId: string,
    command: Command
  ) {
    const scope = { network: context.network, chainId, keyDomainId, accountId }
    const snapshot = await readActiveStorageV2Snapshot(context.repository)
    const active = snapshot?.manifest.activeAccount
    if (!snapshot || active?.keyDomainId !== keyDomainId || active.accountId !== accountId) {
      throw new Error('Active account changed. Review this action again.')
    }
    const account = snapshot.accounts.find(
      item => item.keyDomainId === keyDomainId && item.id === accountId
    )
    if (!account) throw new Error('Active account metadata is unavailable')
    const { source } = resolveKeyDomain(snapshot.keyDomains, active.keyDomainId)
    const enabled = source.kind !== 'software' || (await context.isNetworkEnabled(scope))
    const capabilities = registry.capabilities(
      { ...scope, source, accountIndex: account.accountIndex, enabled },
      'zcash'
    )
    const operation: Adapter[Command] = capabilities?.adapter[command]
    if (!capabilities?.[command] || !operation) {
      throw new Error('Zcash operation is unavailable for this account')
    }
    return { scope, operation }
  }

  return {
    async rotate<Result>(
      walletId: string,
      accountId: string,
      assertActive: (walletId: string, accountId: string) => Promise<void>,
      rotation: Rotation<Result>
    ) {
      await assertActive(walletId, accountId)
      const { scope, operation } = await authorize(walletId, accountId, 'rotate')
      return operation(scope, rotation)
    },
    async resync<Scope extends Recovery>(request: Resync<Scope>) {
      const { recovery } = request
      await recovery.assertCurrent()
      const { scope, operation } = await authorize(recovery.walletId, recovery.accountId, 'resync')
      await operation(scope, request)
    }
  }
}
