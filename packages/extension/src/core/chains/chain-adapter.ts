import {
  keySourceSupportsAddressFamily,
  keySourceSupportsChainFamily
} from '@/core/accounts/application/key-source-chain-policy'
import { executionCapabilities, type ExecutionMode } from '@/core/accounts/execution-identity'
import type { KeyDomainSource } from '@/core/keyring/domain'
import { CHAIN_FAMILIES, CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { addressAdapters, type AddressAdapter } from './address-adapter'
import type { ActivityItem, ActivityScope } from '@/core/activity'
import type { PortfolioSourceReader } from '@/ports/portfolio-source'
import type { Network, Transaction } from '@/types'
import {
  parseChainId,
  type AddressGatedChainRegistry,
  type ChainDefinition,
  type ChainFamily
} from './registry'

export interface ChainAdapterScope {
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly chainId: string
}

export interface ChainAdapterAccount extends ChainAdapterScope {
  readonly source: KeyDomainSource
  readonly accountIndex: number
  readonly enabled: boolean
}

export type AdapterFamily = {
  [Family in ChainFamily]: (typeof CHAIN_FAMILY_POLICY)[Family]['flag'] extends null
    ? never
    : Family
}[ChainFamily]

export type ChainFamilyAdapter<Operations, Family extends AdapterFamily = AdapterFamily> = Readonly<
  Operations & { family: Family; address: AddressAdapter }
>

export function defineChainCapabilities<const Table extends Record<AdapterFamily, object>>(
  table: Table & Record<Exclude<keyof Table, AdapterFamily>, never>
) {
  const families = CHAIN_FAMILIES.filter(
    (family): family is AdapterFamily => CHAIN_FAMILY_POLICY[family].flag !== null
  )
  return Object.freeze(
    Object.fromEntries(
      families.map(family => {
        if (!table[family]) throw new Error(`Missing ${family} chain adapter`)
        return [
          family,
          Object.freeze({ ...table[family], family, address: addressAdapters[family] })
        ]
      })
    )
  ) as { readonly [Family in AdapterFamily]: ChainFamilyAdapter<Table[Family], Family> }
}

export interface TransactionAdapter<
  Build extends readonly unknown[],
  Review,
  Estimate extends readonly unknown[],
  Fee,
  Submission
> {
  readonly buildTransaction: (...input: Build) => Review | Promise<Review>
  readonly estimateFee: (...input: Estimate) => Promise<Fee>
  readonly sendTransaction: (review: Review) => Promise<Submission>
}

export interface ActivityReadOptions {
  readonly forDisplay?: boolean
  readonly includeSupplemental?: boolean
  readonly accountMode?: 'main' | 'private' | 'all'
  readonly chainIds?: readonly string[]
  readonly historyPageCount?: number
  readonly protocolProvider?: 'Confidential Intents'
}

export interface Rotation<Result> {
  readonly prepare: (walletId: string, accountId: string) => Promise<unknown>
  readonly rotate: (walletId: string, accountId: string) => Promise<Result>
}

export interface Recovery {
  readonly walletId: string
  readonly accountId: string
  readonly network: Network
  readonly assertCurrent: () => Promise<void>
}

export interface Resync<Scope extends Recovery> {
  readonly recovery: Scope
  readonly birthdayHeight: number
  readonly schedule: (walletId: string, run: () => Promise<void>) => Promise<void>
  readonly resync: (scope: Scope, birthdayHeight: number) => Promise<void>
}

export interface AccountOperations<BalanceContext> {
  readonly balance: (
    chain: ChainDefinition,
    context: BalanceContext
  ) => readonly PortfolioSourceReader[]
  readonly history?: (
    scope: ActivityScope,
    options: ActivityReadOptions,
    load: (scope: ActivityScope, options: ActivityReadOptions) => Promise<readonly Transaction[]>
  ) => Promise<{
    transactions: readonly Transaction[]
    activity: { items: ActivityItem[]; skippedRecordCount: number }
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

export class ChainAdapterRegistry<Adapter extends ChainFamilyAdapter<AccountOperations<never>>> {
  private readonly families = new Map<ChainFamily, Adapter>()

  constructor(
    private readonly network: Network,
    private readonly chains: AddressGatedChainRegistry,
    adapters: readonly Adapter[]
  ) {
    for (const adapter of adapters) {
      if (this.families.has(adapter.family)) throw new Error('Duplicate chain family adapter')
      this.families.set(adapter.family, adapter)
    }
  }

  registrations(): readonly { chain: ChainDefinition; adapter: Adapter }[] {
    return this.chains.list().flatMap(chain => {
      const adapter = this.families.get(chain.family)
      return adapter ? [{ chain, adapter }] : []
    })
  }

  resolve(scope: ChainAdapterScope, family: ChainFamily) {
    if (scope.network !== this.network || !scope.keyDomainId || !scope.accountId) return undefined
    const chain = this.chains.get(parseChainId(scope.chainId).id)
    if (!chain || chain.family !== family) return undefined
    const adapter = this.families.get(family)
    return adapter ? { chain, adapter } : undefined
  }

  capabilities(
    account: ChainAdapterAccount,
    family: ChainFamily,
    mode: ExecutionMode = 'main',
    bound = false
  ) {
    const registration = this.resolve(account, family)
    if (
      !registration ||
      !account.enabled ||
      !keySourceSupportsAddressFamily(account.source, family)
    ) {
      return undefined
    }
    const { chain, adapter } = registration
    const execution = executionCapabilities(
      { walletSource: account.source, accountIndex: account.accountIndex },
      chain,
      mode,
      account.network,
      bound
    )
    const canManage = keySourceSupportsChainFamily(account.source, family)
    return {
      adapter,
      balance: typeof adapter.balance === 'function',
      history: typeof adapter.history === 'function',
      rotate:
        canManage &&
        typeof adapter.rotate === 'function' &&
        chain.capabilities.address.supportsRotation,
      resync: canManage && typeof adapter.resync === 'function',
      execution
    }
  }
}
