import type { PrivateKeyFamily } from '@/config/multichain-feature-flags'
import { readHardwarePrincipal } from '@/core/keyring/domain/hardware-credential'
import {
  globalPeaReader,
  createEvmPrivateAddressReader
} from '@/infrastructure/chains/evm/evm-account-identity'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { readHardwarePrivateAddress } from '../hardware/private-account'
import type { AccountId } from '@/core/accounts/domain'
import {
  keySourceSupportsAddressFamily,
  loadActiveReceiveWalletSet,
  resolveKeyDomain
} from '@/core/accounts/application'
import type { WalletDAppActiveAccount } from '../dapp/wallet-dapp-connection'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  type AddressGatedChainRegistry
} from '@/core/chains/registry'
import { BITCOIN_ADDRESS_POLICY } from '@/core/chains/bitcoin'
import { privateIdentityPolicy } from '@/core/accounts/execution-identity'
import { accountCanCompleteIncognitoSetup } from '@/core/dapp/dapp-execution-mode'
import type { ChainAccount } from '@/core/accounts/domain'
import type { KeyDomainId } from '@/core/keyring/domain'
import type { HardwareCredentialMetadata } from '@/core/keyring/domain'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { EvmNetworkConfig } from '@/config/networks'
import { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import {
  BitcoinMultichainDerivationClient,
  type BitcoinAddressDerivationPort
} from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import type { StorageV2GenerationId } from '@/core/storage/storage-v2-types'
import type { StorageV2ReadRepository } from '@/core/storage/storage-v2-repository'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import {
  isWalletNetworkEnabled,
  readAccountDeletionFilter,
  readWalletMetadata
} from '@/lib/wallet-metadata-storage'
import { credentialSession } from '../wallet/credential-session'

export const accountIdentityReaders = Object.freeze({
  readHardwarePrivateAddress,
  resolvePrivateExecutionAddress: globalPeaReader(
    new EvmMultichainSigningClient({ credentials: credentialSession }),
    () => credentialSession.hasUnlockSession()
  )
})

type AccountNetworksRepository = Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>

export interface AccountNetworkAddressSummary {
  readonly value: string
  readonly scheme: string
  readonly privacy: 'transparent' | 'shielded' | 'mixed'
  readonly preferredForReceive: boolean
}

export interface AccountNetworkSummary {
  readonly chainId: string
  readonly addresses: readonly AccountNetworkAddressSummary[]
  readonly accountDerivationPath?: string
  readonly privateExecutionAddress?: string
}

export interface AccountNetworksSummary {
  readonly walletId: KeyDomainId
  readonly walletDisplayName: string
  readonly walletCreatedAt: number
  readonly walletSource:
    | Readonly<{ readonly kind: 'software' }>
    | Readonly<{
        readonly kind: 'private-key'
        readonly chainFamily: PrivateKeyFamily
        readonly bitcoinNetwork?: 'mainnet' | 'testnet'
      }>
    | Readonly<{
        readonly kind: 'hardware'
        readonly hardware: HardwareCredentialMetadata
        readonly confidentialPrincipal?: 'evm' | 'near'
      }>
  readonly accountId: AccountId
  readonly accountDisplayName: string
  readonly accountIndex: number
  readonly active: boolean
  readonly networks: readonly AccountNetworkSummary[]
}

export interface AccountNetworksCatalog {
  readonly generationId: StorageV2GenerationId
  readonly mainKeyDomainId: KeyDomainId | null
  readonly accounts: readonly AccountNetworksSummary[]
}

type AccountNetworkFilter = (
  scope: { readonly keyDomainId: KeyDomainId; readonly accountId: AccountId },
  family: AccountNetworkFamily,
  chainId: string
) => boolean | Promise<boolean>

export interface AccountNetworksCoordinatorOptions {
  readonly repository: AccountNetworksRepository
  readonly readAccountDeletionFilter?: typeof readAccountDeletionFilter
  readonly chains: AddressGatedChainRegistry
  readonly createNetworkFilter?: () => AccountNetworkFilter
  readonly getZcashShieldedReceiveAddress?: (scope: {
    readonly keyDomainId: KeyDomainId
    readonly accountId: AccountId
    readonly chainId: string
  }) => string | null
  readonly bitcoinDerivation?: BitcoinAddressDerivationPort
  readonly readHardwarePrivateAddress?: typeof readHardwarePrivateAddress
  readonly evmPeaDerivation?: Readonly<{
    deriveGlobalPea(
      keyDomainId: KeyDomainId,
      addressIndex: number
    ): Promise<Readonly<{ readonly address: string }>>
  }>
  readonly nearPeaDerivation?: Readonly<{
    deriveNearPea(
      keyDomainId: KeyDomainId,
      accountIndex: number
    ): Promise<Readonly<{ readonly address: string }>>
  }>
}

export function privateAddressReaders(
  options: Pick<AccountNetworksCoordinatorOptions, 'evmPeaDerivation' | 'nearPeaDerivation'>,
  keyDomainId: KeyDomainId
) {
  const readers: Partial<
    Record<
      AccountNetworkFamily,
      (index: number, entry?: ChainAccount) => Promise<string> | undefined
    >
  > = {
    evm: (index, entry) =>
      options.evmPeaDerivation
        ?.deriveGlobalPea(
          keyDomainId,
          entry ? parseEvmAccountBinding(entry, entry.scope.chainId).addressIndex : index
        )
        .then(result => result.address),
    near: index =>
      options.nearPeaDerivation?.deriveNearPea(keyDomainId, index).then(result => result.address)
  }
  return readers
}

export class AccountNetworksCoordinator {
  constructor(private readonly options: AccountNetworksCoordinatorOptions) {}

  canSetupIncognito(account: AccountNetworksSummary | null | undefined) {
    return accountCanCompleteIncognitoSetup(account, DEFAULT_NETWORK, this.options.chains.list())
  }

  bindingTargets(account: AccountNetworksSummary) {
    const targets = new Map<AccountNetworkFamily, Set<string>>()
    for (const entry of account.networks) {
      const chain = this.options.chains.get(entry.chainId as ChainAccount['scope']['chainId'])
      if (!chain) continue
      const policy = privateIdentityPolicy(chain)
      if (policy?.kind(account) !== 'bound' || !policy.canSetup(account, DEFAULT_NETWORK)) continue
      const missing = targets.get(chain.family) ?? new Set<string>()
      if (!entry.privateExecutionAddress) missing.add(entry.chainId)
      targets.set(chain.family, missing)
    }
    return targets
  }

  async readActiveAccount(): Promise<WalletDAppActiveAccount | null> {
    const active = await loadActiveReceiveWalletSet({
      repository: this.options.repository,
      chainRegistry: this.options.chains
    })
    const selection = active?.catalog.activeAccount
    if (!selection) return null
    const deleted = await this.options.readAccountDeletionFilter?.()
    if (deleted?.(selection.keyDomainId, selection.accountId)) return null
    const networkEnabled = this.networkFilter(active.catalog.keyDomains)
    return {
      reference: { walletId: selection.keyDomainId, accountId: selection.accountId },
      chainIds: (
        await Promise.all(
          active.availableChainAccounts.map(async item =>
            (await networkEnabled(selection, item.chain.family, item.chain.id))
              ? item.chain.id
              : null
          )
        )
      ).flatMap(chainId => (chainId === null ? [] : [chainId]))
    }
  }

  private networkFilter(
    keyDomains: readonly { readonly id: KeyDomainId; readonly source: { readonly kind: string } }[]
  ): AccountNetworkFilter {
    const enabled = this.options.createNetworkFilter?.()
    return (scope, family, chainId) => {
      if (keyDomains.find(item => item.id === scope.keyDomainId)?.source.kind !== 'software') {
        return true
      }
      return enabled?.(scope, family, chainId) ?? true
    }
  }

  async readCatalog(
    options: Readonly<{ deriveMissingAddresses?: boolean }> = {}
  ): Promise<AccountNetworksCatalog | null> {
    const deriveMissingAddresses = options.deriveMissingAddresses ?? true
    const pointer = await this.options.repository.getActivePointer()
    if (!pointer) return null

    const snapshot = await this.options.repository.getSnapshot(pointer.generationId)
    if (!snapshot) throw new Error('Active Storage V2 generation is missing')
    if (
      snapshot.manifest.status !== 'verified' ||
      snapshot.manifest.generationId !== pointer.generationId ||
      snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint
    ) {
      throw new Error('Active Storage V2 generation does not match its pointer')
    }

    const chainOrder = new Map(
      this.options.chains.list().map((chain, index) => [chain.id, index] as const)
    )
    const deleted = await this.options.readAccountDeletionFilter?.()
    const visible = snapshot.accounts.filter(account => !deleted?.(account.keyDomainId, account.id))
    const networkEnabled = this.networkFilter(snapshot.keyDomains)
    const accounts = await Promise.all(
      visible.map(async account => {
        const keyDomain = resolveKeyDomain(snapshot.keyDomains, account.keyDomainId)
        const seenChains = new Set<string>()
        const identityAccount = {
          walletSource: keyDomain.source,
          accountIndex: account.accountIndex
        }
        const boundReader = createEvmPrivateAddressReader({
          readHardwarePrivateAddress: this.options.readHardwarePrivateAddress
        })
        const privateAddresses = new Map<string, Promise<string>>()
        const readers = privateAddressReaders(this.options, account.keyDomainId)
        const networks = (
          await Promise.all(
            snapshot.chainAccounts
              .filter(
                chainAccount =>
                  chainAccount.scope.keyDomainId === account.keyDomainId &&
                  chainAccount.scope.accountId === account.id
              )
              .map(async chainAccount => {
                const chain = this.options.chains.get(chainAccount.scope.chainId)
                if (!chain || !keySourceSupportsAddressFamily(keyDomain.source, chain.family))
                  return []
                if (!(await networkEnabled(chainAccount.scope, chain.family, chain.id))) return []
                if (seenChains.has(chain.id)) {
                  throw new Error('Account has duplicate enabled ChainAccounts')
                }
                seenChains.add(chain.id)

                // Rotation changes the receive selection, not the immutable account identity.
                const selectedShielded =
                  chain.family === 'zcash'
                    ? this.options.getZcashShieldedReceiveAddress?.(chainAccount.scope)
                    : null
                let addresses: readonly AccountNetworkAddressSummary[] = snapshot.addresses
                  .filter(
                    address =>
                      address.chainAccountId === chainAccount.id &&
                      address.purpose !== 'change' &&
                      (address.purpose === 'receive' || address.preferredForReceive) &&
                      chain.capabilities.address.addressSchemes.includes(address.scheme)
                  )
                  .sort(
                    (left, right) =>
                      Number(right.preferredForReceive) - Number(left.preferredForReceive)
                  )
                  .map(address =>
                    Object.freeze({
                      value:
                        selectedShielded &&
                        address.scheme === 'zcash-shielded-unified' &&
                        address.preferredForReceive
                          ? selectedShielded
                          : address.value,
                      scheme: address.scheme,
                      privacy: address.privacy,
                      preferredForReceive: address.preferredForReceive
                    })
                  )

                const bitcoinDerivation = this.options.bitcoinDerivation
                if (
                  chain.family === 'bitcoin' &&
                  keyDomain.source.kind === 'software' &&
                  bitcoinDerivation &&
                  deriveMissingAddresses
                ) {
                  try {
                    const persistedAddresses = addresses
                    addresses = Object.freeze(
                      await Promise.all(
                        BITCOIN_ADDRESS_POLICY.importDiscovery.map(async target => {
                          const persisted = persistedAddresses.find(
                            address => address.scheme === target.addressScheme
                          )
                          if (persisted) {
                            return Object.freeze({
                              ...persisted,
                              preferredForReceive: target.createByDefault
                            })
                          }
                          const derived = await bitcoinDerivation.deriveAddress(
                            account.keyDomainId,
                            {
                              chainId: chain.id,
                              addressType: target.addressType,
                              accountIndex: account.accountIndex,
                              change: false,
                              addressIndex: 0
                            }
                          )
                          return Object.freeze({
                            value: derived.address,
                            scheme: derived.addressScheme,
                            privacy: 'transparent' as const,
                            preferredForReceive: target.createByDefault
                          })
                        })
                      )
                    )
                  } catch (error) {
                    if (
                      !(error instanceof Error) ||
                      (error.message !== 'Wallet is locked' &&
                        error.message !== 'Credential is not unlocked')
                    ) {
                      throw error
                    }
                    // Public metadata stays readable while the credential session is locked.
                  }
                }

                let privateExecutionAddress: string | undefined
                const policy = privateIdentityPolicy(chain)
                if (deriveMissingAddresses && policy?.kind(identityAccount) === 'bound') {
                  privateExecutionAddress =
                    chain.family === 'near'
                      ? await this.options.readHardwarePrivateAddress?.(chainAccount)
                      : await boundReader({
                          chainAccount,
                          keyDomainSource: keyDomain.source,
                          generationId: pointer.generationId
                        })
                } else if (deriveMissingAddresses && policy?.kind(identityAccount) === 'derived') {
                  const key = JSON.stringify([
                    chain.family,
                    chainAccount.derivation.path,
                    chainAccount.identity.value
                  ])
                  try {
                    const derived =
                      privateAddresses.get(key) ??
                      readers[chain.family]?.(account.accountIndex, chainAccount)
                    if (derived) {
                      privateAddresses.set(key, derived)
                      privateExecutionAddress = await derived
                      if (!policy.isAddress(privateExecutionAddress, addresses))
                        throw new Error('Invalid Confidential address')
                    }
                  } catch (error) {
                    if (
                      !(error instanceof Error) ||
                      (error.message !== 'Wallet is locked' &&
                        error.message !== 'Credential is not unlocked')
                    )
                      throw error
                  }
                }

                if (addresses.length === 0) {
                  throw new Error('Enabled ChainAccount has no displayable Address')
                }
                return [
                  Object.freeze({
                    chainId: chain.id,
                    addresses: Object.freeze(addresses),
                    ...(chain.family === 'zcash'
                      ? { accountDerivationPath: chainAccount.derivation.path }
                      : {}),
                    ...(privateExecutionAddress === undefined ? {} : { privateExecutionAddress })
                  })
                ]
              })
          )
        )
          .flat()
          .sort(
            (left, right) =>
              (chainOrder.get(left.chainId) ?? Number.MAX_SAFE_INTEGER) -
              (chainOrder.get(right.chainId) ?? Number.MAX_SAFE_INTEGER)
          )

        return Object.freeze({
          walletId: account.keyDomainId,
          walletDisplayName: keyDomain.displayName,
          walletCreatedAt: keyDomain.createdAt,
          walletSource:
            keyDomain.source.kind === 'software'
              ? Object.freeze({ kind: 'software' as const })
              : keyDomain.source.kind === 'private-key'
                ? Object.freeze({
                    kind: 'private-key' as const,
                    chainFamily: keyDomain.source.chainFamily,
                    ...(keyDomain.source.bitcoinNetwork === undefined
                      ? {}
                      : { bitcoinNetwork: keyDomain.source.bitcoinNetwork })
                  })
                : Object.freeze({
                    kind: 'hardware' as const,
                    hardware: Object.freeze({
                      vendor: keyDomain.source.vendor,
                      firmwareProfile: keyDomain.source.firmwareProfile,
                      capabilities: keyDomain.source.capabilities
                    }),
                    ...(readHardwarePrincipal(
                      keyDomain.source,
                      keyDomain.source.confidentialPrincipal
                    )
                      ? { confidentialPrincipal: keyDomain.source.confidentialPrincipal }
                      : {})
                  }),
          accountId: account.id,
          accountDisplayName: account.displayName,
          accountIndex: account.accountIndex,
          active:
            snapshot.manifest.activeAccount?.keyDomainId === account.keyDomainId &&
            snapshot.manifest.activeAccount.accountId === account.id,
          networks: Object.freeze(networks)
        })
      })
    )

    return Object.freeze({
      generationId: pointer.generationId,
      mainKeyDomainId: snapshot.manifest.mainKeyDomainId ?? null,
      accounts: Object.freeze(accounts)
    })
  }
}

export function createBackgroundAccountNetworksCoordinator(
  customEvmNetworks: readonly EvmNetworkConfig[] = [],
  getZcashShieldedReceiveAddress?: AccountNetworksCoordinatorOptions['getZcashShieldedReceiveAddress']
): AccountNetworksCoordinator {
  return new AccountNetworksCoordinator({
    repository: new IndexedDbStorageV2Repository(),
    readAccountDeletionFilter,
    chains: createBuildAddressGatedChainRegistry(
      createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
    ),
    bitcoinDerivation: new BitcoinMultichainDerivationClient({ credentials: credentialSession }),
    evmPeaDerivation: new EvmMultichainSigningClient({ credentials: credentialSession }),
    readHardwarePrivateAddress,
    nearPeaDerivation: new NearMultichainSigningClient({ credentials: credentialSession }),
    getZcashShieldedReceiveAddress,
    createNetworkFilter: () => {
      let metadata: ReturnType<typeof readWalletMetadata> | undefined
      return async (scope, family, chainId) => {
        metadata ??= readWalletMetadata()
        return isWalletNetworkEnabled(
          await metadata,
          scope.keyDomainId,
          scope.accountId,
          DEFAULT_NETWORK,
          family,
          chainId
        )
      }
    }
  })
}
