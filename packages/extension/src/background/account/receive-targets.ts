import { loadActiveReceiveWalletSet } from '@/core/accounts/application'
import type { AccountId } from '@/core/accounts/domain'
import type {
  AdditionalReceiveTarget as ReceiveTarget,
  ReceiveTargetFamily
} from '@/core/chains/contracts/receive-target'
import {
  decodeReceiveTarget,
  supportsAdditionalReceiveTargets
} from '@/core/chains/receive-targets'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  type AddressGatedChainRegistry
} from '@/core/chains/registry'
import type { KeyDomainId } from '@/core/keyring/domain'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { EvmNetworkConfig } from '@/config/networks'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import type { StorageV2GenerationId } from '@/core/storage/storage-v2-types'
import type { StorageV2ReadRepository } from '@/core/storage/storage-v2-repository'
import type { BitcoinAddressBalanceCatalog } from '@/core/chains/bitcoin/address-balances'
import { getBitcoinAccountPreferences } from '../chains/bitcoin/bitcoin-account-preferences'
import { createBitcoinReceiveTargetSelector } from '../chains/bitcoin/bitcoin-receive-target'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { isStoredAccountNetworkEnabled } from '@/lib/wallet-metadata-storage'
import {
  selectPreferredReceiveAddress,
  type ReceiveAccountScope,
  type ReceiveTargetSelector
} from './receive-target-selection'

type ReceiveTargetsRepository = Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>

export type AdditionalReceiveTarget = ReceiveTarget<{ chainId: string }>

export interface AdditionalReceiveTargetsSnapshot {
  readonly generationId: StorageV2GenerationId
  readonly keyDomainId: KeyDomainId
  readonly accountId: AccountId
  readonly targets: readonly AdditionalReceiveTarget[]
}

export interface AdditionalReceiveTargetsCoordinatorOptions {
  readonly repository: ReceiveTargetsRepository
  readonly chains: AddressGatedChainRegistry
  readonly isNetworkEnabled?: (
    scope: ReceiveAccountScope,
    family: AccountNetworkFamily,
    chainId: string
  ) => boolean | Promise<boolean>
  readonly selectors?: { readonly [Family in ReceiveTargetFamily]?: ReceiveTargetSelector<Family> }
}

export class AdditionalReceiveTargetsCoordinator {
  constructor(private readonly options: AdditionalReceiveTargetsCoordinatorOptions) {}

  readCurrentActive(): Promise<AdditionalReceiveTargetsSnapshot | null> {
    return this.read()
  }

  readActive(scope: ReceiveAccountScope): Promise<AdditionalReceiveTargetsSnapshot | null> {
    return this.read(scope)
  }

  private async read(
    scope?: ReceiveAccountScope
  ): Promise<AdditionalReceiveTargetsSnapshot | null> {
    const active = await loadActiveReceiveWalletSet({
      repository: this.options.repository,
      chainRegistry: this.options.chains
    })
    if (!active?.activeAccount) return null
    if (
      scope &&
      (active.activeAccount.keyDomainId !== scope.keyDomainId ||
        active.activeAccount.id !== scope.accountId)
    ) {
      return null
    }

    const targets: AdditionalReceiveTarget[] = []
    const chainIds = new Set<string>()
    const releaseOrder = new Map(
      this.options.chains.list().map((chain, index) => [chain.id, index] as const)
    )
    const orderedChainAccounts = [...active.availableChainAccounts].sort(
      (left, right) =>
        (releaseOrder.get(left.chain.id) ?? Number.MAX_SAFE_INTEGER) -
        (releaseOrder.get(right.chain.id) ?? Number.MAX_SAFE_INTEGER)
    )
    const selectedAccount = active.activeAccount
    const selectedScope = Object.freeze({
      keyDomainId: selectedAccount.keyDomainId,
      accountId: selectedAccount.id
    })
    const isSoftwareWallet =
      active.catalog.keyDomains.find(item => item.id === selectedAccount.keyDomainId)?.source
        .kind === 'software'
    for (const available of orderedChainAccounts) {
      const { chain } = available
      if (!supportsAdditionalReceiveTargets(chain.family)) continue
      if (
        isSoftwareWallet &&
        this.options.isNetworkEnabled &&
        !(await this.options.isNetworkEnabled(selectedScope, chain.family, chain.id))
      ) {
        continue
      }
      if (chainIds.has(chain.id)) {
        throw new Error('Active receive targets contain a duplicate chain')
      }
      chainIds.add(chain.id)
      const select = this.options.selectors?.[chain.family] ?? selectPreferredReceiveAddress
      const selected = await select(available, selectedScope)
      const target = decodeReceiveTarget(chain, {
        ...selected,
        chainId: chain.id,
        kind: chain.family
      })
      targets.push(Object.freeze({ chainId: chain.id, ...target }))
    }

    return Object.freeze({
      generationId: active.generationId,
      ...selectedScope,
      targets: Object.freeze(targets)
    })
  }
}

export function createBackgroundAdditionalReceiveTargetsCoordinator(
  customEvmNetworks: readonly EvmNetworkConfig[],
  readBitcoinAddressBalances: () => Promise<BitcoinAddressBalanceCatalog | null>
): AdditionalReceiveTargetsCoordinator {
  return new AdditionalReceiveTargetsCoordinator({
    repository: new IndexedDbStorageV2Repository(),
    chains: createBuildAddressGatedChainRegistry(
      createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
    ),
    isNetworkEnabled: (scope, family, chainId) =>
      isStoredAccountNetworkEnabled(
        scope.keyDomainId,
        scope.accountId,
        DEFAULT_NETWORK,
        family,
        chainId
      ),
    selectors: {
      bitcoin: createBitcoinReceiveTargetSelector(
        DEFAULT_NETWORK,
        getBitcoinAccountPreferences(),
        readBitcoinAddressBalances
      )
    }
  })
}
