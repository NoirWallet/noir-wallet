import {
  keySourceSupportsAddressFamily,
  keySourceSupportsChainFamily
} from '@/core/accounts/application/key-source-chain-policy'
import { executionCapabilities, type ExecutionMode } from '@/core/accounts/execution-identity'
import type { KeyDomainSource } from '@/core/keyring/domain'
import type { Network } from '@/types'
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

export interface ChainFamilyAdapter {
  readonly family: ChainFamily
  readonly balance: unknown
  readonly history?: unknown
  readonly rotate?: unknown
  readonly resync?: unknown
}

export class ChainAdapterRegistry<Adapter extends ChainFamilyAdapter> {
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
