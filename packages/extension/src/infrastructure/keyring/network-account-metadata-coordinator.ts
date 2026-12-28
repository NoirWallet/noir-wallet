import {
  parseAccountId,
  parseAddressId,
  parseChainAccountId,
  type AccountId,
  type Address,
  type ChainAccount
} from '@/core/accounts/domain'
import { bytesToHex } from '@/lib/bytes'
import { commitCredentialBoundStorageV2Pointer } from '@/core/keyring/application'
import { parseKeyDomainId, type KeyDomainId } from '@/core/keyring/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import type { DerivedBitcoinAddress } from '@/core/chains/bitcoin'
import { getNearNetworkConfig } from '@/config/networks'
import {
  nearImplicitAccountIdFromPublicKey,
  parseNearAccountId,
  parseNearPublicKey
} from '@/core/chains/near'
import { applyPinnedNearIdentity } from '@/infrastructure/chains/near'
import { softwareAccountPath } from '@/core/wallet/software-account-path'
import {
  hasSoftwareNetworkAccountPolicy,
  softwareNetworkAccounts,
  type SoftwareNetworkAccountFamily
} from '@/core/wallet/software-network-accounts'
import type { AccountAddresses, AccountData, Network } from '@/types'
import {
  parseStorageV2GenerationId,
  parseStorageV2Snapshot,
  parseStorageV2SourceFingerprint
} from '@/infrastructure/persistence/schema'
import {
  STORAGE_V2_SCHEMA_VERSION,
  type StorageV2GenerationId,
  type StorageV2Snapshot
} from '@/core/storage/storage-v2-types'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type { StorageV2Repository } from '@/core/storage/storage-v2-repository'

export interface NetworkAccountMetadataInput {
  readonly keyDomainId: KeyDomainId
  readonly accountId: AccountId
  readonly accountIndex: number
  readonly zcashNetwork: Network
  readonly zcashChainId: string
  readonly zcashAddresses: AccountAddresses
  readonly bitcoin: DerivedBitcoinAddress
  readonly publicAccounts?: readonly DerivedSoftwareNetworkAccount[]
  readonly near?: DerivedEd25519NetworkAccount
}

export interface DerivedSoftwareNetworkAccount {
  readonly family: SoftwareNetworkAccountFamily
  readonly chainId: string
  readonly address: string
  readonly publicKey: string
  readonly derivationPath: string
}

export interface DerivedEd25519NetworkAccount {
  readonly chainId: string
  readonly address: string
  readonly publicKey: string
  readonly derivationPath: string
  readonly implicitAddress?: string
  readonly accountIds?: readonly string[]
  /**
   * `unavailable` means named-account lookup failed. An existing named identity
   * stays in place so the next unlock can retry. A resolved lookup may replace it.
   */
  readonly namedAccountDiscovery?: 'resolved' | 'unavailable'
}

export interface PinnedNearIdentitySource {
  readonly address: string
  readonly implicitAddress: string | null
}

export interface NearIdentityChange {
  readonly keyDomainId: string
  readonly accountId: string
}

export interface NetworkAccountMetadataCoordinatorOptions {
  readonly credentialRepository: CredentialRepository
  readonly storageRepository: StorageV2Repository
  readonly commitPointer?: typeof commitCredentialBoundStorageV2Pointer
  readonly now?: () => number
  readonly readNearIdentityPin?: (scope: {
    readonly walletId: string
    readonly accountId: string
  }) => Promise<PinnedNearIdentitySource | null>
  readonly onNearIdentityChanged?: (change: NearIdentityChange) => Promise<void>
}

export interface SynchronizeNetworkAccountMetadataResult {
  readonly status: 'synchronized' | 'already-synchronized' | 'storage-v2-inactive'
  readonly generationId?: StorageV2GenerationId
  readonly addedChainAccounts: number
}

const MAX_COMMIT_ATTEMPTS = 3
const NEAR_MAINNET_CHAIN_ID = getNearNetworkConfig('mainnet').chainId
const TEXT_ENCODER = new TextEncoder()

function zcashPath(network: Network, index: number) {
  return `m/32'/${network === 'mainnet' ? 133 : 1}'/${index}'`
}

function matchesDerivedAddress(
  address: Address,
  value: string,
  scheme: string,
  derivation: ChainAccount['derivation']
) {
  return (
    address.value === value &&
    address.scheme === scheme &&
    address.derivation?.scheme === derivation.scheme &&
    address.derivation.path === derivation.path
  )
}

export function networkMetadataInventory(snapshot: StorageV2Snapshot, network: Network) {
  const software = new Set<string>(
    snapshot.keyDomains.filter(domain => domain.source.kind === 'software').map(domain => domain.id)
  )
  const scope = (walletId: string, accountId: string) => JSON.stringify([walletId, accountId])
  const accounts = new Map(
    snapshot.accounts.map(account => [scope(account.keyDomainId, account.id), account.accountIndex])
  )
  const chains = new Map<string, ChainAccount[]>()
  const addresses = new Map<string, Address[]>()
  for (const chain of snapshot.chainAccounts) {
    const key = scope(chain.scope.keyDomainId, chain.scope.accountId)
    const list = chains.get(key) ?? []
    list.push(chain)
    chains.set(key, list)
  }
  for (const address of snapshot.addresses) {
    const list = addresses.get(address.chainAccountId) ?? []
    list.push(address)
    addresses.set(address.chainAccountId, list)
  }
  return (walletId: string, account: AccountData) => {
    const key = scope(walletId, account.id)
    const index = account.derivationIndex
    const entries = chains.get(key) ?? []
    const nearChainIds = entries
      .map(entry => entry.scope.chainId)
      .filter(id => id.startsWith('near:'))
    function matches(
      chainId: string,
      scheme: string,
      path: string,
      addressScheme: string,
      expected?: string,
      namedIdentity = false
    ) {
      const chain = entries.find(entry => entry.scope.chainId === chainId)
      if (
        !chain ||
        chain.derivation.scheme !== scheme ||
        chain.derivation.path !== path ||
        chain.identity.kind !== 'account-identifier' ||
        (expected !== undefined && chain.identity.value !== expected)
      )
        return false
      const identity = chain.identity.value
      return (
        addresses
          .get(chain.id)
          ?.some(address =>
            namedIdentity
              ? address.scheme === addressScheme &&
                address.value === identity &&
                address.preferredForReceive
              : matchesDerivedAddress(address, identity, addressScheme, { scheme, path })
          ) === true
      )
    }
    function complete(
      families: readonly SoftwareNetworkAccountFamily[],
      near: boolean,
      pin: PinnedNearIdentitySource | null
    ) {
      const local = account.networkAddresses?.[network]
      if (
        !software.has(walletId) ||
        accounts.get(key) !== index ||
        !local?.shielded ||
        !local.transparent ||
        account.networkBirthdayHeights?.[network] === undefined
      )
        return false
      const zcashId = getZcashChainId(network)
      const zcash = entries.find(entry => entry.scope.chainId === zcashId)
      const receivers = zcash && addresses.get(zcash.id)
      if (
        !matches(
          zcashId,
          'zip32-unified',
          zcashPath(network, index),
          'zcash-full-unified',
          local.fullUnified ?? local.shielded
        ) ||
        !receivers?.some(
          address =>
            address.scheme === 'zcash-transparent-p2pkh' && address.value === local.transparent
        ) ||
        !receivers.some(
          address => address.scheme === 'zcash-shielded-unified' && address.value === local.shielded
        )
      )
        return false
      if (
        !matches(
          getBitcoinChainId(network),
          'bip84',
          `m/84'/${network === 'mainnet' ? 0 : 1}'/${index}'/0/0`,
          'bitcoin-p2wpkh'
        )
      )
        return false
      for (const family of families) {
        const policy = softwareNetworkAccounts[family]
        const { scheme, path } = policy.derivation(network, index)
        if (!matches(policy.chainId(network), scheme, path, policy.addressScheme)) return false
      }
      if (!near) return true
      const nearId = getNearNetworkConfig(network).chainId
      const chain = entries.find(entry => entry.scope.chainId === nearId)
      const path = softwareAccountPath('near', network, index)
      return (
        !!chain &&
        matches(nearId, 'slip10', path, 'near', pin?.address, true) &&
        addresses
          .get(chain.id)
          ?.some(
            address =>
              address.scheme === 'near' &&
              address.derivation?.scheme === 'slip10' &&
              address.derivation.path === path &&
              (!pin?.implicitAddress || pin.implicitAddress === address.value)
          ) === true
      )
    }
    return { nearChainIds, complete }
  }
}

interface NetworkAddressDefinition {
  readonly role: string
  readonly value: string
  readonly scheme: Address['scheme']
  readonly purpose: Address['purpose']
  readonly derivation?: ChainAccount['derivation']
  readonly rotatable: boolean
  readonly preferredForReceive: boolean
  readonly privacy: Address['privacy']
  readonly walletCompatibility: Address['walletCompatibility']
}

interface NetworkChainAccountDefinition {
  readonly chainId: string
  readonly role: string
  readonly derivation: ChainAccount['derivation']
  readonly identity: string
  readonly addresses: readonly NetworkAddressDefinition[]
  readonly reconcileExisting?: boolean
  readonly completeReceiveAddress?: boolean
  readonly preserveExistingOnDiscoveryFailure?: boolean
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(value))
  return bytesToHex(new Uint8Array(digest))
}

function stableEntityId(kind: 'chain-account' | 'address', scope: string, role: string): string {
  return `${kind}:network-account-v1:${encodeURIComponent(scope)}:${encodeURIComponent(role)}`
}

function materializeAddresses(
  definition: NetworkChainAccountDefinition,
  scope: string,
  chainAccountId: ChainAccount['id']
): readonly Address[] {
  return definition.addresses.map(({ role, ...address }) =>
    Object.freeze({
      id: parseAddressId(stableEntityId('address', scope, `${definition.role}:${role}`)),
      chainAccountId,
      ...address,
      ...(address.derivation === undefined ? {} : { derivation: Object.freeze(address.derivation) })
    })
  )
}

function assertAccountIndex(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** 31) {
    throw new Error('Invalid network Account index')
  }
  return value
}

type NormalizedInput = NetworkAccountMetadataInput & {
  readonly publicDefinitions: readonly NetworkChainAccountDefinition[]
}

function normalizeInput(value: NetworkAccountMetadataInput): NormalizedInput {
  const keyDomainId = parseKeyDomainId(value.keyDomainId)
  const accountId = parseAccountId(value.accountId)
  const accountIndex = assertAccountIndex(value.accountIndex)
  const zcashChainId = parseChainId(value.zcashChainId).id
  const bitcoinChainId = parseChainId(value.bitcoin.chainId).id
  if (!zcashChainId.startsWith('bip122:') || !bitcoinChainId.startsWith('bip122:')) {
    throw new Error('Network Account metadata requires Zcash and Bitcoin chains')
  }
  if (
    value.zcashAddresses.transparent.length === 0 ||
    value.zcashAddresses.shielded.length === 0 ||
    value.bitcoin.address.length === 0 ||
    value.bitcoin.accountIndex !== accountIndex ||
    value.bitcoin.change ||
    value.bitcoin.addressIndex !== 0 ||
    value.bitcoin.addressType !== 'p2wpkh'
  ) {
    throw new Error('Network Account metadata contains incomplete default receive addresses')
  }
  const publicDefinitions = (value.publicAccounts ?? []).map(account =>
    defineSoftwarePublicAccount(account, value.zcashNetwork, accountIndex)
  )
  const near =
    value.near === undefined
      ? undefined
      : normalizeNearAccount(value.near, value.zcashNetwork, accountIndex)
  const chainIds = [zcashChainId, bitcoinChainId, ...publicDefinitions.map(item => item.chainId)]
  if (near) chainIds.push(near.chainId)
  if (new Set(chainIds).size !== chainIds.length) {
    throw new Error('Duplicate network ChainAccount metadata input')
  }
  return Object.freeze({
    ...value,
    keyDomainId,
    accountId,
    accountIndex,
    zcashChainId,
    bitcoin: Object.freeze({ ...value.bitcoin, chainId: bitcoinChainId }),
    publicDefinitions,
    ...(near === undefined ? {} : { near })
  })
}

function defineSoftwarePublicAccount(
  value: DerivedSoftwareNetworkAccount,
  network: Network,
  accountIndex: number
): NetworkChainAccountDefinition {
  const { family } = value
  if (!hasSoftwareNetworkAccountPolicy(family)) {
    throw new Error('Unsupported software network Account metadata family')
  }
  const policy = softwareNetworkAccounts[family]
  const chainId = parseChainId(value.chainId).id
  if (chainId !== policy.chainId(network)) {
    throw new Error(`Network Account metadata ${family} chain does not match the target network`)
  }
  const derivation = policy.derivation(network, accountIndex)
  if (value.derivationPath !== derivation.path) {
    throw new Error(`Network Account metadata ${family} derivation index mismatch`)
  }
  const identity = policy.validateIdentity(value.address, value.publicKey)
  return {
    chainId,
    role: `${family}:${chainId}`,
    derivation,
    identity,
    completeReceiveAddress: true,
    addresses: [
      {
        role: 'receive-0',
        value: identity,
        scheme: policy.addressScheme,
        purpose: 'receive',
        derivation,
        rotatable: false,
        preferredForReceive: true,
        privacy: 'transparent',
        walletCompatibility: 'broad'
      }
    ]
  }
}

function normalizeNearAccount(
  value: DerivedEd25519NetworkAccount,
  network: Network,
  accountIndex: number
): DerivedEd25519NetworkAccount {
  const chainId = parseChainId(value.chainId)
  if (chainId.namespace !== 'near') {
    throw new Error('Network Account metadata requires a near chain')
  }
  const expectedPath = softwareAccountPath('near', network, accountIndex)
  if (value.derivationPath !== expectedPath) {
    throw new Error('Network Account metadata near derivation index mismatch')
  }
  const address = parseNearAccountId(value.address)
  const publicKey = parseNearPublicKey(value.publicKey)
  const implicitAddress = nearImplicitAccountIdFromPublicKey(publicKey)
  const storedImplicitAddress = parseNearAccountId(value.implicitAddress ?? address)
  const accountIds = Object.freeze(
    (
      value.accountIds ??
      (address === storedImplicitAddress ? [address] : [address, storedImplicitAddress])
    ).map(accountId => parseNearAccountId(accountId))
  )
  if (
    value.namedAccountDiscovery !== undefined &&
    value.namedAccountDiscovery !== 'resolved' &&
    value.namedAccountDiscovery !== 'unavailable'
  ) {
    throw new Error('Network Account metadata NEAR discovery status is invalid')
  }
  if (value.namedAccountDiscovery === 'unavailable' && address !== implicitAddress) {
    throw new Error('Network Account metadata NEAR identity mismatch')
  }
  if (
    storedImplicitAddress !== implicitAddress ||
    !accountIds.includes(address) ||
    !accountIds.includes(implicitAddress) ||
    new Set(accountIds).size !== accountIds.length
  ) {
    throw new Error('Network Account metadata NEAR identity mismatch')
  }
  return Object.freeze({
    chainId: chainId.id,
    address,
    publicKey,
    derivationPath: expectedPath,
    implicitAddress,
    accountIds,
    ...(value.namedAccountDiscovery === undefined
      ? {}
      : { namedAccountDiscovery: value.namedAccountDiscovery })
  })
}

export class NetworkAccountMetadataCoordinator {
  private readonly commitPointer: typeof commitCredentialBoundStorageV2Pointer
  private readonly now: () => number
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly options: NetworkAccountMetadataCoordinatorOptions) {
    this.commitPointer = options.commitPointer ?? commitCredentialBoundStorageV2Pointer
    this.now = options.now ?? Date.now
  }

  synchronize(
    values: readonly NetworkAccountMetadataInput[]
  ): Promise<SynchronizeNetworkAccountMetadataResult> {
    const result = this.queue.catch(() => {}).then(() => this.run(values))
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async run(
    values: readonly NetworkAccountMetadataInput[]
  ): Promise<SynchronizeNetworkAccountMetadataResult> {
    const inputs = values
      .map(normalizeInput)
      .sort((left, right) =>
        `${left.keyDomainId}:${left.accountId}`.localeCompare(
          `${right.keyDomainId}:${right.accountId}`
        )
      )
    const inputScopes = inputs.map(input => `${input.keyDomainId}:${input.accountId}`)
    if (new Set(inputScopes).size !== inputScopes.length) {
      throw new Error('Duplicate network Account metadata input')
    }

    for (let attempt = 0; attempt < MAX_COMMIT_ATTEMPTS; attempt += 1) {
      const pointer = await this.options.storageRepository.getActivePointer()
      if (!pointer) {
        return Object.freeze({
          status: 'storage-v2-inactive' as const,
          addedChainAccounts: 0
        })
      }
      const source = await this.options.storageRepository.getSnapshot(pointer.generationId)
      if (!source) throw new Error('Active Storage V2 generation is missing')
      if (
        source.manifest.status !== 'verified' ||
        source.manifest.generationId !== pointer.generationId ||
        source.manifest.sourceFingerprint !== pointer.sourceFingerprint ||
        source.manifest.verifiedAt === undefined
      ) {
        throw new Error('Active Storage V2 generation does not match its pointer')
      }

      const keyDomains = new Map(source.keyDomains.map(item => [item.id, item]))
      const accounts = new Map(
        source.accounts.map(item => [`${item.keyDomainId}:${item.id}`, item])
      )
      const existingScopes = new Map(
        source.chainAccounts.map(item => [
          `${item.scope.keyDomainId}:${item.scope.accountId}:${item.scope.chainId}`,
          item
        ])
      )
      const newChainAccounts: (typeof source.chainAccounts)[number][] = []
      const newAddresses: (typeof source.addresses)[number][] = []
      const updatedChainAccounts = new Map<
        (typeof source.chainAccounts)[number]['id'],
        (typeof source.chainAccounts)[number]
      >()
      const replacementAddresses = new Map<
        (typeof source.chainAccounts)[number]['id'],
        readonly (typeof source.addresses)[number][]
      >()
      const identityChanges: NearIdentityChange[] = []

      for (const input of inputs) {
        const keyDomain = keyDomains.get(input.keyDomainId)
        const account = accounts.get(`${input.keyDomainId}:${input.accountId}`)
        if (!keyDomain || keyDomain.source.kind !== 'software' || !account) {
          throw new Error('Network Account metadata does not match a software Wallet')
        }
        if (account.accountIndex !== input.accountIndex) {
          throw new Error('Network Account metadata derivation index mismatch')
        }
        const scope = `${input.keyDomainId}:${input.accountId}`
        const path = zcashPath(input.zcashNetwork, input.accountIndex)
        const zcashIdentity = input.zcashAddresses.fullUnified ?? input.zcashAddresses.shielded
        const near = await this.nearAccountForSync(input)
        const definitions: NetworkChainAccountDefinition[] = [
          {
            chainId: input.zcashChainId,
            role: `zcash:${input.zcashChainId}`,
            derivation: {
              scheme: 'zip32-unified',
              path
            },
            identity: zcashIdentity,
            addresses: [
              {
                role: 'full-unified',
                value: zcashIdentity,
                scheme: 'zcash-full-unified',
                purpose: 'identity' as const,
                derivation: {
                  scheme: 'zip32-unified',
                  path
                },
                rotatable: false,
                preferredForReceive: false,
                privacy: 'mixed' as const,
                walletCompatibility: 'limited' as const
              },
              {
                role: 'shielded',
                value: input.zcashAddresses.shielded,
                scheme: 'zcash-shielded-unified',
                purpose: 'receive' as const,
                rotatable: true,
                preferredForReceive: true,
                privacy: 'shielded' as const,
                walletCompatibility: 'limited' as const
              },
              {
                role: 'transparent',
                value: input.zcashAddresses.transparent,
                scheme: 'zcash-transparent-p2pkh',
                purpose: 'receive' as const,
                rotatable: false,
                preferredForReceive: false,
                privacy: 'transparent' as const,
                walletCompatibility: 'broad' as const
              }
            ]
          },
          {
            chainId: input.bitcoin.chainId,
            role: `bitcoin:${input.bitcoin.chainId}`,
            derivation: {
              scheme: input.bitcoin.derivationScheme,
              path: input.bitcoin.derivationPath
            },
            identity: input.bitcoin.address,
            addresses: [
              {
                role: 'receive-0',
                value: input.bitcoin.address,
                scheme: input.bitcoin.addressScheme,
                purpose: 'receive' as const,
                derivation: {
                  scheme: input.bitcoin.derivationScheme,
                  path: input.bitcoin.derivationPath
                },
                rotatable: true,
                preferredForReceive: true,
                privacy: 'transparent' as const,
                walletCompatibility: 'broad' as const
              }
            ]
          },
          ...input.publicDefinitions,
          ...(near === undefined
            ? []
            : [
                {
                  chainId: near.chainId,
                  role: `near:${near.chainId}`,
                  derivation: { scheme: 'slip10', path: near.derivationPath },
                  identity: near.address,
                  addresses: (near.accountIds ?? [near.address]).map(address => ({
                    role: `account:${address}`,
                    value: address,
                    scheme: 'near' as const,
                    purpose: 'receive' as const,
                    ...(address === near.implicitAddress
                      ? {
                          derivation: {
                            scheme: 'slip10' as const,
                            path: near.derivationPath
                          }
                        }
                      : {}),
                    rotatable: false,
                    preferredForReceive: address === near.address,
                    privacy: 'transparent' as const,
                    walletCompatibility: 'broad' as const
                  })),
                  reconcileExisting: true,
                  preserveExistingOnDiscoveryFailure: near.namedAccountDiscovery === 'unavailable'
                }
              ])
        ]

        for (const definition of definitions) {
          const scopeKey = `${scope}:${definition.chainId}`
          const existing = existingScopes.get(scopeKey)
          if (existing && definition.preserveExistingOnDiscoveryFailure) continue
          if (existing) {
            if (
              existing.identity.kind !== 'account-identifier' ||
              existing.derivation.scheme !== definition.derivation.scheme ||
              existing.derivation.path !== definition.derivation.path
            ) {
              throw new Error('Existing network ChainAccount does not match derived metadata')
            }
            if (existing.identity.value !== definition.identity && !definition.reconcileExisting) {
              throw new Error('Existing network ChainAccount does not match derived metadata')
            }
            if (definition.reconcileExisting) {
              if (existing.identity.value !== definition.identity) {
                identityChanges.push(
                  Object.freeze({
                    keyDomainId: input.keyDomainId,
                    accountId: input.accountId
                  })
                )
              }
              const nextChainAccount = Object.freeze({
                ...existing,
                identity: Object.freeze({
                  kind: 'account-identifier' as const,
                  value: definition.identity
                })
              })
              const nextAddresses = materializeAddresses(definition, scope, existing.id)
              const currentAddresses = source.addresses.filter(
                address => address.chainAccountId === existing.id
              )
              if (JSON.stringify(nextChainAccount) !== JSON.stringify(existing)) {
                updatedChainAccounts.set(existing.id, nextChainAccount)
              }
              if (JSON.stringify(nextAddresses) !== JSON.stringify(currentAddresses)) {
                replacementAddresses.set(existing.id, Object.freeze(nextAddresses))
              }
            } else if (definition.completeReceiveAddress) {
              const [expected] = materializeAddresses(definition, scope, existing.id)
              const current = source.addresses.filter(
                address => address.chainAccountId === existing.id
              )
              if (
                !current.some(address =>
                  matchesDerivedAddress(
                    address,
                    expected.value,
                    expected.scheme,
                    definition.derivation
                  )
                )
              ) {
                replacementAddresses.set(
                  existing.id,
                  Object.freeze([
                    ...current.filter(address => address.id !== expected.id),
                    expected
                  ])
                )
              }
            }
            continue
          }
          const chainAccountId = parseChainAccountId(
            stableEntityId('chain-account', scope, definition.role)
          )
          newChainAccounts.push(
            Object.freeze({
              id: chainAccountId,
              scope: Object.freeze({
                keyDomainId: input.keyDomainId,
                accountId: input.accountId,
                chainId: parseChainId(definition.chainId).id
              }),
              derivation: Object.freeze(definition.derivation),
              identity: Object.freeze({
                kind: 'account-identifier' as const,
                value: definition.identity
              }),
              createdAt: account.createdAt
            })
          )
          newAddresses.push(...materializeAddresses(definition, scope, chainAccountId))
          existingScopes.set(scopeKey, newChainAccounts[newChainAccounts.length - 1])
        }
      }

      if (
        newChainAccounts.length === 0 &&
        updatedChainAccounts.size === 0 &&
        replacementAddresses.size === 0
      ) {
        return Object.freeze({
          status: 'already-synchronized' as const,
          generationId: pointer.generationId,
          addedChainAccounts: 0
        })
      }

      const sourceFingerprint = parseStorageV2SourceFingerprint(
        await sha256(
          JSON.stringify({
            schema: 'network-account-metadata-v2',
            sourceGenerationId: pointer.generationId,
            entities: [
              ...newChainAccounts.map(item => item.id),
              ...new Set([...updatedChainAccounts.keys(), ...replacementAddresses.keys()])
            ]
          })
        )
      )
      const generationId = parseStorageV2GenerationId(
        `storage-v2:network-accounts:${sourceFingerprint}`
      )
      const timestamp = Math.max(source.manifest.verifiedAt, pointer.committedAt, this.now())
      const nextChainAccounts = Object.freeze([
        ...source.chainAccounts.map(account => updatedChainAccounts.get(account.id) ?? account),
        ...newChainAccounts
      ])
      const replacedAddressIds = new Set(replacementAddresses.keys())
      const nextAddresses = Object.freeze([
        ...source.addresses.filter(address => !replacedAddressIds.has(address.chainAccountId)),
        ...[...replacementAddresses.values()].flat(),
        ...newAddresses
      ])
      const target = parseStorageV2Snapshot({
        manifest: {
          ...source.manifest,
          generationId,
          sourceFingerprint,
          counts: {
            keyDomains: source.keyDomains.length,
            accounts: source.accounts.length,
            chainAccounts: nextChainAccounts.length,
            addresses: nextAddresses.length
          },
          createdAt: timestamp,
          verifiedAt: timestamp
        },
        keyDomains: source.keyDomains,
        accounts: source.accounts,
        chainAccounts: nextChainAccounts,
        addresses: nextAddresses
      })
      await this.options.storageRepository.stage(target)
      let status
      try {
        status = await this.commitPointer(
          this.options.storageRepository,
          this.options.credentialRepository,
          {
            schemaVersion: STORAGE_V2_SCHEMA_VERSION,
            generationId,
            sourceFingerprint,
            committedAt: timestamp
          },
          pointer.generationId
        )
      } catch (error) {
        if (
          (await this.options.storageRepository.getActivePointer())?.generationId === generationId
        ) {
          await this.emitNearIdentityChanges(identityChanges)
          return Object.freeze({
            status: 'synchronized' as const,
            generationId,
            addedChainAccounts: newChainAccounts.length
          })
        }
        await this.options.storageRepository.discardUncommittedGeneration(generationId)
        throw error
      }
      if (status === 'committed') {
        await this.emitNearIdentityChanges(identityChanges)
        return Object.freeze({
          status: 'synchronized' as const,
          generationId,
          addedChainAccounts: newChainAccounts.length
        })
      }
      if (status !== 'active-generation-changed') {
        await this.options.storageRepository.discardUncommittedGeneration(generationId)
        throw new Error(`Network Account metadata commit failed: ${status}`)
      }
      const active = await this.options.storageRepository.getActivePointer()
      if (active?.generationId === generationId) {
        await this.emitNearIdentityChanges(identityChanges)
        return Object.freeze({
          status: 'synchronized' as const,
          generationId,
          addedChainAccounts: newChainAccounts.length
        })
      }
      await this.options.storageRepository.discardUncommittedGeneration(generationId)
    }
    throw new Error('Network Account metadata changed concurrently too many times')
  }

  private async nearAccountForSync(
    input: NetworkAccountMetadataInput
  ): Promise<DerivedEd25519NetworkAccount | undefined> {
    if (input.near === undefined) return undefined
    if (
      input.near.chainId !== NEAR_MAINNET_CHAIN_ID ||
      this.options.readNearIdentityPin === undefined
    ) {
      return input.near
    }
    const pin = await this.options.readNearIdentityPin({
      walletId: input.keyDomainId,
      accountId: input.accountId
    })
    if (pin === null) return input.near
    return applyPinnedNearIdentity(input.near, pin)
  }

  private async emitNearIdentityChanges(changes: readonly NearIdentityChange[]): Promise<void> {
    const notify = this.options.onNearIdentityChanged
    if (!notify || changes.length === 0) return
    const seen = new Set<string>()
    for (const change of changes) {
      const key = `${change.keyDomainId}:${change.accountId}`
      if (seen.has(key)) continue
      seen.add(key)
      await notify(change)
    }
  }
}
