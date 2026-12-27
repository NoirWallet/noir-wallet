import type { EvmNetworkConfig } from '@/config/networks'
import { ZCASH_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { resolveKeyDomain } from '@/core/accounts/application/key-source-chain-policy'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { ChainAdapterRegistry, type ChainAdapterScope } from '@/core/chains/chain-adapter'
import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId,
  parseChainId,
  type AddressGatedChainRegistry,
  type ChainDefinition,
  type ChainFamily
} from '@/core/chains/registry'
import type { Network, Transaction } from '@/types'
import type { StorageV2ReadRepository } from '@/ports/repositories'
import type { ActivityReadOptions } from '@/infrastructure/activity/activity-coordinator'
import { projectZcashV1Activity } from '@/infrastructure/activity/zcash-v1-activity-source'
import type { ActivityScope } from '@/core/activity'
import {
  SingleChainPortfolioCoordinator,
  type SingleChainPortfolioCoordinatorOptions,
  type UnifiedPortfolioCoordinatorOptions
} from '@/infrastructure/portfolio'
import { EvmPortfolioCoordinator, type EvmPortfolioCoordinatorOptions } from './evm'

type BalanceReaders = Pick<
  UnifiedPortfolioCoordinatorOptions,
  'evmPortfolios' | 'bitcoinPortfolio' | 'solanaPortfolio' | 'nearPortfolio' | 'readZcashState'
>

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
  readonly bitcoin: () => BalanceReaders['bitcoinPortfolio']
  readonly solana: () => Pick<SingleChainPortfolioCoordinatorOptions, 'chainId' | 'readSource'>
  readonly near: () => Pick<SingleChainPortfolioCoordinatorOptions, 'chainId' | 'readSource'>
  readonly zcash: BalanceReaders['readZcashState']
}

type HistoryReader = (
  scope: ActivityScope,
  options: ActivityReadOptions
) => Promise<readonly Transaction[]>
interface Rotation<Result> {
  readonly prepare: (walletId: string, accountId: string) => Promise<unknown>
  readonly rotate: (walletId: string, accountId: string) => Promise<Result>
}

interface Recovery {
  readonly walletId: string
  readonly accountId: string
  readonly network: Network
  readonly assertCurrent: () => Promise<void>
}

interface Resync<Scope extends Recovery> {
  readonly recovery: Scope
  readonly birthdayHeight: number
  readonly schedule: (walletId: string, run: () => Promise<void>) => Promise<void>
  readonly resync: (scope: Scope, birthdayHeight: number) => Promise<void>
}

interface Adapter {
  readonly family: ChainFamily
  readonly balance: (chain: ChainDefinition, context: BalanceContext) => Partial<BalanceReaders>
  readonly history?: (
    scope: ActivityScope,
    options: ActivityReadOptions,
    load: HistoryReader
  ) => Promise<{
    transactions: readonly Transaction[]
    activity: ReturnType<typeof projectZcashV1Activity>
  }>
  readonly rotate?: <Result>(
    scope: ChainAdapterScope,
    operation: Rotation<Result>
  ) => Promise<Result>
  readonly resync?: <Scope extends Recovery>(
    scope: ChainAdapterScope,
    operation: Resync<Scope>
  ) => Promise<void>
}

function singleChain(family: 'near' | 'solana'): Adapter {
  return {
    family,
    balance: (chain, context) => {
      const source = context[family]()
      if (parseChainId(source.chainId).id !== chain.id) return {}
      const reader = new SingleChainPortfolioCoordinator({ ...context.common, ...source, family })
      return family === 'near' ? { nearPortfolio: reader } : { solanaPortfolio: reader }
    }
  }
}

const adapters: readonly Adapter[] = [
  {
    family: 'zcash',
    balance: (_, context) => ({ readZcashState: context.zcash }),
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
  {
    family: 'evm',
    balance: (chain, context) => ({
      evmPortfolios: context.evmNetworks
        .filter(config => parseChainId(config.chainId).id === chain.id)
        .map(config => ({
          chainId: chain.id,
          portfolio: new EvmPortfolioCoordinator({
            ...context.common,
            chainId: chain.id,
            ...context.evmRpc(config, chain.id),
            ...context.identityReaders
          })
        }))
    })
  },
  { family: 'bitcoin', balance: (_, context) => ({ bitcoinPortfolio: context.bitcoin() }) },
  singleChain('solana'),
  singleChain('near')
]

export function createChainAdapters(network: Network, chains: AddressGatedChainRegistry) {
  return new ChainAdapterRegistry(network, chains, adapters)
}

export function registerBalanceReaders(
  registry: ReturnType<typeof createChainAdapters>,
  context: BalanceContext
): BalanceReaders {
  const readers: BalanceReaders = { readZcashState: context.zcash, evmPortfolios: [] }
  for (const { chain, adapter } of registry.registrations()) {
    const registration = adapter.balance(chain, context)
    Object.assign(readers, registration, {
      evmPortfolios: [...(readers.evmPortfolios ?? []), ...(registration.evmPortfolios ?? [])]
    })
  }
  return readers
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
