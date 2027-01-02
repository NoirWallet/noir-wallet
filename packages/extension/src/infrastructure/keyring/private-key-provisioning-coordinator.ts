import type { PrivateKeyFamily } from '@/config/multichain-feature-flags'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import {
  parseCredentialGenerationId as parseSessionCredentialGenerationId,
  parseGlobalUnlockEpoch,
  parseSessionKeyDomainId,
  type KeyringCommandBinding,
  type KeyringCommandPayload
} from '@/core/keyring/ports'
import { bytesToHex } from '@/lib/bytes'
import { formatWalletLogPrefix } from '@/lib/logger'
import { parseAccountId, parseAddressId, parseChainAccountId } from '@/core/accounts/domain'
import {
  parseSupportedBitcoinAddress,
  type BitcoinSupportedAddressType
} from '@/core/chains/bitcoin'
import {
  nearImplicitAccountIdFromPublicKey,
  nearPublicKeyFromImplicitAccountId,
  parseNearAccountId,
  parseNearAnyPublicKey,
  parseNearPublicKey
} from '@/core/chains/near'
import { parseNearAccessKeyChainId, type NearAccessKeyStore } from '@/core/chains/near/access-keys'
import {
  indexImportedNearAccounts,
  liveNearAccountsFromSnapshot,
  type ImportedNearAccountOwner
} from '@/core/chains/near/imported-near-account'
import { PRIVATE_KEY_IMPORT_MAX_CHARACTERS } from '@/core/keyring/application/private-key-import-detection'
import {
  isMlDsaPrivateKeyImport,
  mlDsaPrivateKeyDerivationRequests,
  privateKeyWalletIdentityPreimage,
  type NearPrivateKeyType
} from '@/core/keyring/application/private-key-near-import'
import {
  applyPinnedNearIdentity,
  createConfiguredNearRpcClient,
  discoverNearAccounts,
  type DiscoverNearAccountCandidatesResult,
  type NearAccountDiscoveryResult
} from '@/infrastructure/chains/near'
import { getBitcoinChainId, parseChainId } from '@/core/chains/registry'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import {
  buildChainAccountVerificationAnchorRef,
  commitCredentialBoundStorageV2Pointer
} from '@/core/keyring/application'
import {
  CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
  CREDENTIAL_SET_SCHEMA_VERSION,
  parseCredentialGenerationId,
  parseCredentialRef,
  parseEngineCredentialRef,
  parseKeyDomainId,
  type PrivateKeyCredentialScope
} from '@/core/keyring/domain'
import {
  getEvmNetworkConfig,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import type { Network } from '@/types'
import { authenticatePrivateKeyCredentialEnvelope } from './credential-envelope-authentication'
import {
  parseCredentialArtifactRef,
  parseCredentialTransactionId,
  parseStorageV2GenerationId,
  parseStorageV2Snapshot,
  parseStorageV2SourceFingerprint
} from '@/infrastructure/persistence/schema'
import {
  CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
  type CredentialTransactionJournal,
  type CredentialTransactionPhase
} from '@/core/keyring/ports/credential-repository-types'
import { STORAGE_V2_SCHEMA_VERSION, type StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type { StorageV2Repository } from '@/core/storage/storage-v2-repository'
import {
  assertExactKeys,
  parseRawEncryptedVault,
  parseRawNearMlDsaAccessKey,
  parseRawNearPeaAccount,
  readHex,
  readLiteral,
  readRecord,
  readString,
  type RawEncryptedVault
} from '@/core/keyring/protocol/raw-wallet-engine'
import { BackgroundMultichainTransport } from './multichain/background-transport'

export interface PrivateKeyProvisioningInput {
  readonly privateKey: string
  readonly chainFamily: PrivateKeyFamily
  readonly displayName: string
  readonly password: string
  readonly network: Network
  readonly evmChainIds?: readonly string[]
  readonly nearKeyType?: NearPrivateKeyType
  readonly nearAccountId?: string
}

export type PrivateKeyPreviewInput = Omit<
  PrivateKeyProvisioningInput,
  'displayName' | 'nearAccountId'
>

export interface PrivateKeyNearDiscoveryAccount {
  readonly accountId: string
  readonly kind: 'named' | 'implicit'
  readonly balanceYocto: string | null
  readonly keySchemes: readonly NearPrivateKeyType[]
  readonly fullAccess: boolean
  readonly alreadyImported: boolean
  readonly existingWalletId?: string
  readonly existingAccountId?: string
}

export interface PrivateKeyNearDiscovery {
  readonly nearKeyType: NearPrivateKeyType
  readonly implicitAccountId: string | null
  readonly truncated: boolean
  readonly namedLookup: 'ready' | 'unavailable'
  readonly accounts: readonly PrivateKeyNearDiscoveryAccount[]
}

export interface PrivateKeyPreviewResult {
  readonly chainFamily: PrivateKeyFamily
  readonly addresses: readonly Readonly<{
    chainId: string
    address: string
    addressScheme: DerivedPublicAccount['addressScheme']
    preferredForReceive: boolean
  }>[]
  readonly nearDiscovery?: PrivateKeyNearDiscovery
}

export interface PrivateKeyProvisioningResult {
  readonly status: 'committed' | 'already-committed'
  readonly generationId: string
  readonly transactionId: string
  readonly keyDomainId: string
  readonly accountId: string
}

export interface ImportedNearAccountDiscoveryInput {
  readonly network: Network
  readonly publicKey: string
}

export interface PrivateKeyProvisioningCoordinatorOptions {
  readonly credentialRepository: CredentialRepository
  readonly storageRepository: StorageV2Repository
  readonly now?: () => number
  readonly createEpochId?: () => string
  readonly discoverNearAccounts?: (
    input: ImportedNearAccountDiscoveryInput
  ) => Promise<NearAccountDiscoveryResult>
  readonly readNearIdentityPin?: (scope: {
    readonly walletId: string
    readonly accountId: string
  }) => Promise<{ readonly address: string; readonly implicitAddress: string | null } | null>
  readonly onNearIdentityChanged?: (change: {
    readonly keyDomainId: string
    readonly accountId: string
  }) => Promise<void>
  readonly discoverNearAccountCandidates?: (input: {
    readonly network: Network
    readonly publicKeys: readonly string[]
    readonly importedAccountIds: ReadonlySet<string>
  }) => Promise<DiscoverNearAccountCandidatesResult>
  readonly listNearIdentityPins?: () => Promise<
    readonly {
      readonly walletId: string
      readonly accountId: string
      readonly address: string
    }[]
  >
  readonly writeNearIdentityPin?: (input: {
    readonly walletId: string
    readonly accountId: string
    readonly address: string
    readonly implicitAddress: string | null
  }) => Promise<void>
  readonly nearAccessKeys?: Pick<NearAccessKeyStore, 'save' | 'setPrimary'>
  readonly createCommandClient?: () => Pick<MultichainCommandClient, 'execute' | 'destroy'>
}

export interface ReconcileImportedNearAccountsResult {
  readonly status: 'unchanged' | 'synchronized'
  readonly upgradedAccounts: number
}

interface DerivedPublicAccount {
  readonly chainId: string
  readonly address: string
  readonly addressScheme:
    | 'evm'
    | 'bitcoin-p2pkh'
    | 'bitcoin-p2sh-p2wpkh'
    | 'bitcoin-p2wpkh'
    | 'bitcoin-p2tr'
    | 'solana'
    | 'near'
  readonly publicKey: string
  readonly masterFingerprint?: string
  readonly scriptPubKey?: string
  readonly redeemScript?: string
}

interface ProvisioningIdentity {
  readonly suffix: string
  readonly keyDomainId: ReturnType<typeof parseKeyDomainId>
  readonly credentialGenerationId: ReturnType<typeof parseCredentialGenerationId>
  readonly credentialSetRef: ReturnType<typeof parseCredentialRef>
  readonly engineCredentialRef: ReturnType<typeof parseEngineCredentialRef>
}

const PRIVATE_KEY_VAULT_FORMAT_VERSION = 2
const MAX_NEAR_RECONCILE_ATTEMPTS = 3
const TEXT_ENCODER = new TextEncoder()
const BITCOIN_ADDRESS_TYPES = Object.freeze(['p2pkh', 'p2sh-p2wpkh', 'p2wpkh', 'p2tr'] as const)

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(value))
  return bytesToHex(new Uint8Array(digest))
}

function encodeVault(value: RawEncryptedVault): Uint8Array {
  return TEXT_ENCODER.encode(JSON.stringify(value))
}

function validateSecretInput(input: PrivateKeyPreviewInput): void {
  if (
    typeof input.privateKey !== 'string' ||
    input.privateKey.length === 0 ||
    input.privateKey.length > PRIVATE_KEY_IMPORT_MAX_CHARACTERS ||
    typeof input.password !== 'string' ||
    input.password.length === 0 ||
    TEXT_ENCODER.encode(input.password).byteLength > 1024 * 1024
  ) {
    throw new Error('Invalid private-key Wallet input')
  }
}

function validateInput(input: PrivateKeyProvisioningInput): void {
  validateSecretInput(input)
  if (
    typeof input.displayName !== 'string' ||
    input.displayName.length === 0 ||
    input.displayName.length > 128 ||
    input.displayName.trim() !== input.displayName
  ) {
    throw new Error('Invalid private-key Wallet input')
  }
}

function privateKeyScopeMatches(
  candidate: {
    readonly chainFamily: PrivateKeyCredentialScope['chainFamily']
    readonly bitcoinNetwork?: Network
  },
  scope: PrivateKeyCredentialScope
): boolean {
  return (
    candidate.chainFamily === scope.chainFamily &&
    candidate.bitcoinNetwork === (scope.chainFamily === 'bip122' ? scope.bitcoinNetwork : undefined)
  )
}

function nextJournal(
  journal: CredentialTransactionJournal,
  phase: CredentialTransactionPhase,
  updatedAt: number
): CredentialTransactionJournal {
  return Object.freeze({
    ...journal,
    phase,
    revision: journal.revision + 1,
    updatedAt: Math.max(journal.updatedAt, updatedAt)
  })
}

function assertAdvanced(status: string, label: string): void {
  if (status !== 'advanced' && status !== 'already-applied') {
    throw new Error(`${label} failed: ${status}`)
  }
}

function entityId(identity: ProvisioningIdentity, kind: string, scope: string): string {
  return entityIdFromSuffix(identity.suffix, kind, scope)
}

function entityIdFromSuffix(suffix: string, kind: string, scope: string): string {
  return `${kind}:private-key-v2:${suffix}:${scope}`
}

function privateKeyIdentitySuffix(keyDomainId: string): string {
  const prefix = 'wallet:private-key-v2:'
  if (!keyDomainId.startsWith(prefix)) {
    throw new Error('Imported NEAR account is not a private-key Wallet')
  }
  const hash = keyDomainId.slice(prefix.length)
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error('Imported NEAR account is not a private-key Wallet')
  }
  return hash.slice(0, 32)
}

async function discoverConfiguredNearAccounts(
  input: ImportedNearAccountDiscoveryInput
): Promise<NearAccountDiscoveryResult> {
  const config = getNearNetworkConfig(input.network)
  return discoverNearAccounts({
    network: input.network,
    publicKey: input.publicKey,
    rpc: createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
  })
}

function withDiscoveredNearAccounts(
  derived: readonly DerivedPublicAccount[],
  discovered: NearAccountDiscoveryResult | null
): readonly DerivedPublicAccount[] {
  if (discovered === null || discovered.primaryAccountId === discovered.implicitAccountId) {
    return derived
  }
  const nearAccounts = derived.filter(item => item.addressScheme === 'near')
  const source = nearAccounts[0]
  if (
    nearAccounts.length !== 1 ||
    source === undefined ||
    source.address !== discovered.implicitAccountId ||
    !discovered.accountIds.includes(discovered.primaryAccountId) ||
    !discovered.accountIds.includes(discovered.implicitAccountId)
  ) {
    throw new Error('Imported NEAR private-key account is invalid')
  }
  const replacement = discovered.accountIds.map(accountId =>
    Object.freeze({ ...source, address: accountId })
  )
  return Object.freeze(derived.flatMap(item => (item === source ? replacement : [item])))
}

function withSelectedNearAccount(
  derived: readonly DerivedPublicAccount[],
  nearAccountId: string
): readonly DerivedPublicAccount[] {
  const nearAccounts = derived.filter(item => item.addressScheme === 'near')
  const source = nearAccounts[0]
  if (nearAccounts.length !== 1 || source === undefined) {
    throw new Error('Imported NEAR private-key account is invalid')
  }
  const selectedAddress = parseNearAccountId(nearAccountId, 'NEAR account')
  const selected = Object.freeze({ ...source, address: selectedAddress })
  const retained =
    /^[0-9a-f]{64}$/.test(source.address) && source.address !== selectedAddress ? source : null
  return Object.freeze(
    derived.flatMap(item => {
      if (item !== source) return [item]
      return retained ? [selected, retained] : [selected]
    })
  )
}

function publicAccountTuples(
  derived: readonly DerivedPublicAccount[]
): (readonly [string, string, string])[] {
  return derived.map(item => [item.chainId, item.address, item.publicKey] as const)
}

function selectedNearAccountId(input: PrivateKeyProvisioningInput): string | undefined {
  if (input.nearAccountId === undefined) return undefined
  if (input.chainFamily !== 'near') throw new Error('Invalid private-key Wallet input')
  return parseNearAccountId(input.nearAccountId, 'NEAR account')
}

async function deriveMlDsaNearAccount(
  commandClient: Pick<MultichainCommandClient, 'execute'>,
  binding: Extract<KeyringCommandBinding, { readonly kind: 'credential' }>,
  chainId: string
): Promise<DerivedPublicAccount> {
  let accessKey: ReturnType<typeof parseRawNearMlDsaAccessKey> | null = null
  for (const request of mlDsaPrivateKeyDerivationRequests()) {
    switch (request.family) {
      case 'near-ml-dsa-65':
        accessKey = await commandClient.execute(
          {
            operation: 'account.derive-public',
            binding,
            payload: {
              family: request.family,
              chainId,
              accountIndex: request.accountIndex
            }
          },
          parseRawNearMlDsaAccessKey
        )
        break
      case 'near-pea':
        await commandClient.execute(
          {
            operation: 'account.derive-public',
            binding,
            payload: { family: request.family, accountIndex: request.accountIndex }
          },
          value => parseRawNearPeaAccount(value, request.accountIndex)
        )
        break
      default: {
        const unexpected: never = request
        throw new Error(`Unexpected NEAR private-key derivation ${String(unexpected)}`)
      }
    }
  }
  if (accessKey === null) throw new Error('Imported NEAR private-key account is invalid')
  return Object.freeze({
    chainId,
    address: accessKey.publicKeyHash,
    addressScheme: 'near',
    publicKey: accessKey.publicKey
  })
}

interface NearIdentityUpgrade {
  readonly chainAccountId: StorageV2Snapshot['chainAccounts'][number]['id']
  readonly keyDomainId: string
  readonly accountId: string
  readonly previousIdentity: string
  readonly primaryAccountId: string
  readonly accountIds: readonly string[]
  readonly suffix: string
  readonly chainId: string
}

function pinnedNearUpgrade(
  chainAccount: StorageV2Snapshot['chainAccounts'][number],
  keyDomainId: string,
  chainId: string,
  pin: { readonly address: string; readonly implicitAddress: string | null }
): NearIdentityUpgrade | null {
  if (chainAccount.identity.kind !== 'account-identifier') return null
  const current = chainAccount.identity.value
  const implicitSource = /^[0-9a-f]{64}$/.test(current) ? current : pin.implicitAddress
  const pinned =
    implicitSource === null ? null : applyPinnedNearIdentity({ address: implicitSource }, pin)
  const address = pinned?.address ?? parseNearAccountId(pin.address, 'NEAR identity')
  if (current === address) return null
  return Object.freeze({
    chainAccountId: chainAccount.id,
    keyDomainId,
    accountId: chainAccount.scope.accountId,
    previousIdentity: current,
    primaryAccountId: address,
    accountIds: pinned?.accountIds ?? Object.freeze([address]),
    suffix: privateKeyIdentitySuffix(keyDomainId),
    chainId
  })
}

function rawBitcoinAddressType(addressType: BitcoinSupportedAddressType) {
  return addressType === 'p2sh-p2wpkh' ? 'p2sh_p2wpkh' : addressType
}

function bitcoinAddressScheme(addressType: BitcoinSupportedAddressType) {
  switch (addressType) {
    case 'p2pkh':
      return 'bitcoin-p2pkh' as const
    case 'p2sh-p2wpkh':
      return 'bitcoin-p2sh-p2wpkh' as const
    case 'p2wpkh':
      return 'bitcoin-p2wpkh' as const
    case 'p2tr':
      return 'bitcoin-p2tr' as const
  }
}

function parseDerivedPublicAccount(
  value: unknown,
  chainId: string,
  addressType?: BitcoinSupportedAddressType
): DerivedPublicAccount {
  const record = readRecord(value, 'Imported private-key public account')
  assertExactKeys(
    record,
    ['chainId', 'derivation', 'identity', 'addresses', 'publicKey'],
    addressType === undefined ? [] : ['masterFingerprint', 'scriptPubKey', 'redeemScript'],
    'Imported private-key public account'
  )
  if (
    record.chainId !== chainId ||
    !Array.isArray(record.addresses) ||
    record.addresses.length !== 1
  ) {
    throw new Error('Imported private-key public account does not match its request')
  }
  const derivation = readRecord(record.derivation, 'Imported private-key derivation')
  const identity = readRecord(record.identity, 'Imported private-key identity')
  const address = readRecord(record.addresses[0], 'Imported private-key address')
  const addressDerivation = readRecord(
    address.derivation,
    'Imported private-key address derivation'
  )
  assertExactKeys(derivation, ['scheme', 'path'], [], 'Imported private-key derivation')
  assertExactKeys(identity, ['kind', 'value'], [], 'Imported private-key identity')
  assertExactKeys(
    address,
    ['value', 'scheme', 'purpose', 'derivation'],
    [],
    'Imported private-key address'
  )
  assertExactKeys(
    addressDerivation,
    ['scheme', 'path'],
    [],
    'Imported private-key address derivation'
  )
  readLiteral(identity.kind, ['account-identifier'], 'Imported private-key identity kind')
  readLiteral(derivation.scheme, ['imported'], 'Imported private-key derivation scheme')
  readLiteral(
    addressDerivation.scheme,
    ['imported'],
    'Imported private-key address derivation scheme'
  )
  if (derivation.path !== 'm' || addressDerivation.path !== 'm') {
    throw new Error('Imported private-key derivation path is invalid')
  }
  const addressValue = readString(address.value, 'Imported private-key address', 128)
  if (identity.value !== addressValue) {
    throw new Error('Imported private-key identity does not match its address')
  }
  const publicKey = readString(record.publicKey, 'Imported private-key public key', 128)
  if (addressType === undefined) {
    const addressScheme = chainId.startsWith('eip155:')
      ? ('evm' as const)
      : chainId.startsWith('solana:')
        ? ('solana' as const)
        : chainId.startsWith('near:')
          ? ('near' as const)
          : null
    if (addressScheme === null) throw new Error('Imported private-key chain is unsupported')
    if (address.scheme !== addressScheme || address.purpose !== 'identity') {
      throw new Error('Imported private-key account is invalid')
    }
    if (addressScheme === 'evm') {
      if (!/^0x[0-9a-fA-F]{40}$/.test(addressValue) || !/^0x0[23][0-9a-f]{64}$/.test(publicKey)) {
        throw new Error('Imported EVM private-key account is invalid')
      }
    } else if (addressScheme === 'solana') {
      if (
        parseSolanaPublicKey(addressValue) !== parseSolanaPublicKey(publicKey) ||
        addressValue !== publicKey
      ) {
        throw new Error('Imported Solana private-key account is invalid')
      }
    } else {
      const nearAddress = parseNearAccountId(addressValue)
      const nearPublicKey = parseNearPublicKey(publicKey)
      if (nearAddress !== nearImplicitAccountIdFromPublicKey(nearPublicKey)) {
        throw new Error('Imported NEAR private-key account is invalid')
      }
    }
    return Object.freeze({ chainId, address: addressValue, addressScheme, publicKey })
  }
  readHex(publicKey, 'Imported Bitcoin private-key public key')
  const addressScheme = bitcoinAddressScheme(addressType)
  if (address.scheme !== addressScheme.replace(/-/g, '_') || address.purpose !== 'receive') {
    throw new Error('Imported Bitcoin private-key account is invalid')
  }
  parseSupportedBitcoinAddress(addressValue, parseChainId(chainId).id, addressType)
  return Object.freeze({
    chainId,
    address: addressValue,
    addressScheme,
    publicKey,
    masterFingerprint: readHex(record.masterFingerprint, 'Imported Bitcoin fingerprint', {
      bytes: 4
    }),
    scriptPubKey: readHex(record.scriptPubKey, 'Imported Bitcoin scriptPubKey'),
    ...(record.redeemScript === undefined
      ? {}
      : { redeemScript: readHex(record.redeemScript, 'Imported Bitcoin redeemScript') })
  })
}

function buildSnapshot(
  source: StorageV2Snapshot | null,
  identity: ProvisioningIdentity,
  scope: PrivateKeyCredentialScope,
  displayName: string,
  derived: readonly DerivedPublicAccount[],
  generationId: ReturnType<typeof parseStorageV2GenerationId>,
  sourceFingerprint: ReturnType<typeof parseStorageV2SourceFingerprint>,
  timestamp: number,
  nearKeyType?: NearPrivateKeyType
): StorageV2Snapshot {
  const accountId = parseAccountId(entityId(identity, 'account', '0'))
  const account = {
    id: accountId,
    keyDomainId: identity.keyDomainId,
    accountIndex: 0,
    displayName,
    createdAt: timestamp
  }
  const byChain = new Map<string, DerivedPublicAccount[]>()
  for (const item of derived) {
    const values = byChain.get(item.chainId) ?? []
    values.push(item)
    byChain.set(item.chainId, values)
  }
  const chainAccounts: StorageV2Snapshot['chainAccounts'][number][] = []
  const addresses: StorageV2Snapshot['addresses'][number][] = []
  for (const [chainId, items] of byChain) {
    const preferred = items.find(item => item.addressScheme === 'bitcoin-p2wpkh') ?? items[0]
    if (!preferred) throw new Error('Imported private-key chain has no public account')
    const chainAccountId = parseChainAccountId(entityId(identity, 'chain-account', chainId))
    chainAccounts.push({
      id: chainAccountId,
      scope: { keyDomainId: identity.keyDomainId, accountId, chainId: parseChainId(chainId).id },
      derivation: { scheme: 'imported', path: 'm' },
      identity: { kind: 'account-identifier', value: preferred.address },
      createdAt: timestamp
    })
    addresses.push(
      ...items.map(item => ({
        id: parseAddressId(
          entityId(
            identity,
            'address',
            items.filter(candidate => candidate.addressScheme === item.addressScheme).length > 1
              ? `${chainId}:${item.addressScheme}:${item.address}`
              : `${chainId}:${item.addressScheme}`
          )
        ),
        chainAccountId,
        value: item.address,
        scheme: item.addressScheme,
        purpose:
          item.addressScheme === 'evm' ||
          item.addressScheme === 'solana' ||
          (item.addressScheme === 'near' && item === preferred)
            ? ('identity' as const)
            : ('receive' as const),
        derivation: { scheme: 'imported', path: 'm' },
        rotatable: false,
        preferredForReceive: item === preferred,
        privacy: 'transparent' as const,
        walletCompatibility: 'broad' as const
      }))
    )
  }
  const keyDomain = {
    id: identity.keyDomainId,
    credentialRef: identity.credentialSetRef,
    source:
      scope.chainFamily === 'near' && nearKeyType !== undefined
        ? { kind: 'private-key' as const, ...scope, nearKeyType }
        : { kind: 'private-key' as const, ...scope },
    displayName,
    createdAt: timestamp
  }
  const keyDomains = [...(source?.keyDomains ?? []), keyDomain]
  const accounts = [...(source?.accounts ?? []), account]
  const allChainAccounts = [...(source?.chainAccounts ?? []), ...chainAccounts]
  const allAddresses = [...(source?.addresses ?? []), ...addresses]
  return parseStorageV2Snapshot({
    manifest: {
      schemaVersion: STORAGE_V2_SCHEMA_VERSION,
      generationId,
      status: 'verified',
      sourceFingerprint,
      mainKeyDomainId: source?.manifest.mainKeyDomainId ?? identity.keyDomainId,
      activeAccount: { keyDomainId: identity.keyDomainId, accountId },
      counts: {
        keyDomains: keyDomains.length,
        accounts: accounts.length,
        chainAccounts: allChainAccounts.length,
        addresses: allAddresses.length
      },
      createdAt: timestamp,
      verifiedAt: timestamp
    },
    keyDomains,
    accounts,
    chainAccounts: allChainAccounts,
    addresses: allAddresses
  })
}

export class PrivateKeyProvisioningCoordinator {
  private readonly now: () => number
  private readonly createEpochId: () => string
  private readonly discoverNearAccounts: (
    input: ImportedNearAccountDiscoveryInput
  ) => Promise<NearAccountDiscoveryResult>
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly options: PrivateKeyProvisioningCoordinatorOptions) {
    this.now = options.now ?? Date.now
    this.createEpochId = options.createEpochId ?? (() => crypto.randomUUID())
    this.discoverNearAccounts = options.discoverNearAccounts ?? discoverConfiguredNearAccounts
  }

  provision(input: PrivateKeyProvisioningInput): Promise<PrivateKeyProvisioningResult> {
    const result = this.queue.catch(() => {}).then(() => this.run(input))
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  preview(input: PrivateKeyPreviewInput): Promise<PrivateKeyPreviewResult> {
    const result = this.queue
      .catch(() => {})
      .then(async () => {
        const { derived, scope } = await this.derive(input)
        const mlDsa = isMlDsaPrivateKeyImport(input)
        const nearDiscovery = await this.nearDiscoveryPreview(input, derived, scope, mlDsa)
        const presented =
          mlDsa || nearDiscovery !== null
            ? derived
            : withDiscoveredNearAccounts(
                derived,
                await this.lookupNearBinding(input.network, scope, derived)
              )
        const primaryNear = presented.find(item => item.addressScheme === 'near')
        return Object.freeze({
          chainFamily: input.chainFamily,
          addresses: Object.freeze(
            presented.map(item =>
              Object.freeze({
                chainId: item.chainId,
                address: item.address,
                addressScheme: item.addressScheme,
                preferredForReceive:
                  item.addressScheme === 'evm' ||
                  item.addressScheme === 'solana' ||
                  item.addressScheme === 'bitcoin-p2wpkh' ||
                  item === primaryNear
              })
            )
          ),
          ...(nearDiscovery === null ? {} : { nearDiscovery })
        })
      })
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async derive(input: PrivateKeyPreviewInput): Promise<
    Readonly<{
      vault: RawEncryptedVault
      derived: readonly DerivedPublicAccount[]
      scope: PrivateKeyCredentialScope
    }>
  > {
    validateSecretInput(input)
    const defaultEvmChainId = parseChainId(getEvmNetworkConfig(input.network).chainId).id
    const evmChainIds =
      input.chainFamily === 'eip155'
        ? [
            ...new Set(
              (input.evmChainIds ?? [defaultEvmChainId]).map(value => parseChainId(value).id)
            )
          ]
        : []
    if (
      input.chainFamily === 'eip155' &&
      (!evmChainIds.includes(defaultEvmChainId) ||
        evmChainIds.some(value => !value.startsWith('eip155:')))
    ) {
      throw new Error('Private-key provisioning requires the build EVM network catalog')
    }
    const scope: PrivateKeyCredentialScope =
      input.chainFamily === 'eip155'
        ? Object.freeze({ chainFamily: 'eip155' })
        : input.chainFamily === 'bip122'
          ? Object.freeze({ chainFamily: 'bip122', bitcoinNetwork: input.network })
          : Object.freeze({ chainFamily: input.chainFamily })
    const provisionalHash = await sha256(
      JSON.stringify([
        'private-key-provision-v2',
        input.chainFamily,
        input.network,
        this.createEpochId()
      ])
    )
    const provisionalIdentity: ProvisioningIdentity = Object.freeze({
      suffix: provisionalHash.slice(0, 32),
      keyDomainId: parseKeyDomainId(`wallet:private-key-v2:provisional:${provisionalHash}`),
      credentialGenerationId: parseCredentialGenerationId(
        `credential-generation:private-key-v2:provisional:${provisionalHash}`
      ),
      credentialSetRef: parseCredentialRef(
        `credential-set:private-key-v2:provisional:${provisionalHash}`
      ),
      engineCredentialRef: parseEngineCredentialRef(
        `credential:private-key-v2:provisional:${provisionalHash}:multichain`
      )
    })
    const binding: Extract<KeyringCommandBinding, { readonly kind: 'credential' }> = Object.freeze({
      kind: 'credential',
      keyDomainId: parseSessionKeyDomainId(provisionalIdentity.keyDomainId),
      credentialGenerationId: parseSessionCredentialGenerationId(
        provisionalIdentity.credentialGenerationId
      ),
      globalUnlockEpoch: parseGlobalUnlockEpoch(`global-unlock:${this.createEpochId()}`)
    })
    const commandClient = this.options.createCommandClient
      ? this.options.createCommandClient()
      : new MultichainCommandClient(new BackgroundMultichainTransport(), {
          defaultTimeoutMs: 120_000,
          maxTimeoutMs: 120_000
        })
    let vault: RawEncryptedVault
    let derived: readonly DerivedPublicAccount[]
    let unlocked = false
    let operationError: unknown
    try {
      vault = await commandClient.execute(
        {
          operation: 'credential.import-private-key',
          binding,
          payload: {
            privateKey: input.privateKey,
            password: input.password,
            chainFamily: input.chainFamily,
            ...(input.chainFamily === 'bip122' ? { bitcoinNetwork: input.network } : {})
          } as KeyringCommandPayload
        },
        parseRawEncryptedVault
      )
      await commandClient.execute(
        { operation: 'credential.unlock', binding, payload: { vault, password: input.password } },
        value => value
      )
      unlocked = true
      if (input.chainFamily === 'eip155') {
        derived = Object.freeze(
          await Promise.all(
            evmChainIds.map(chainId =>
              commandClient.execute(
                {
                  operation: 'account.derive-public',
                  binding,
                  payload: { family: 'evm', chainId, addressIndex: 0 }
                },
                value => parseDerivedPublicAccount(value, chainId)
              )
            )
          )
        )
      } else if (input.chainFamily === 'bip122') {
        const bitcoinChainId = parseChainId(getBitcoinChainId(input.network)).id
        derived = Object.freeze(
          await Promise.all(
            BITCOIN_ADDRESS_TYPES.map(addressType =>
              commandClient.execute(
                {
                  operation: 'account.derive-public',
                  binding,
                  payload: {
                    family: 'bitcoin',
                    chainId: bitcoinChainId,
                    addressType: rawBitcoinAddressType(addressType),
                    accountIndex: 0,
                    change: false,
                    addressIndex: 0
                  }
                },
                value => parseDerivedPublicAccount(value, bitcoinChainId, addressType)
              )
            )
          )
        )
      } else {
        const chainId = parseChainId(
          input.chainFamily === 'solana'
            ? getSolanaNetworkConfig(input.network === 'mainnet' ? 'mainnet' : 'devnet').chainId
            : getNearNetworkConfig(input.network).chainId
        ).id
        derived = Object.freeze([
          input.chainFamily === 'near' && isMlDsaPrivateKeyImport(input)
            ? await deriveMlDsaNearAccount(commandClient, binding, chainId)
            : await commandClient.execute(
                {
                  operation: 'account.derive-public',
                  binding,
                  payload: {
                    family: input.chainFamily,
                    chainId,
                    accountIndex: 0
                  }
                },
                value => parseDerivedPublicAccount(value, chainId)
              )
        ])
      }
    } catch (error) {
      operationError = error
      throw error
    } finally {
      let cleanupError: unknown
      if (unlocked) {
        try {
          await commandClient.execute(
            { operation: 'credential.lock', binding, payload: {} },
            value => value
          )
        } catch (error) {
          cleanupError = error
        }
      }
      await commandClient.destroy()
      if (cleanupError !== undefined && operationError === undefined) throw cleanupError
    }
    return Object.freeze({ vault, derived, scope })
  }

  private async run(input: PrivateKeyProvisioningInput): Promise<PrivateKeyProvisioningResult> {
    validateInput(input)
    const selection = selectedNearAccountId(input)
    const mlDsa = isMlDsaPrivateKeyImport(input)
    if (mlDsa && selection === undefined) {
      throw new Error('Select a NEAR account for this private key')
    }
    const { vault, derived, scope } = await this.derive(input)
    const nearKeyType: NearPrivateKeyType | undefined =
      scope.chainFamily === 'near' ? (mlDsa ? 'ml-dsa-65' : 'ed25519') : undefined
    const identityHash = await sha256(
      JSON.stringify(
        privateKeyWalletIdentityPreimage({
          scope,
          publicAccounts: publicAccountTuples(derived),
          ...(selection === undefined
            ? {}
            : { selection: { network: input.network, nearAccountId: selection } })
        })
      )
    )
    const keyDomainId = parseKeyDomainId(`wallet:private-key-v2:${identityHash}`)
    const activePointer = await this.options.storageRepository.getActivePointer()
    const source = activePointer
      ? await this.options.storageRepository.getSnapshot(activePointer.generationId)
      : null
    if (activePointer && !source) throw new Error('Active Storage V2 generation is missing')
    const existing = source?.keyDomains.find(item => item.id === keyDomainId)
    if (source && existing) {
      if (
        existing.source.kind !== 'private-key' ||
        !privateKeyScopeMatches(existing.source, scope)
      ) {
        throw new Error('Existing imported Wallet identity is inconsistent')
      }
      const existingSet = await this.options.credentialRepository.validateForActivation(
        existing.credentialRef,
        keyDomainId
      )
      if (existingSet.status !== 'active')
        throw new Error('Existing imported Wallet credential is not active')
      if (
        existingSet.record?.manifest.source !== 'private-key' ||
        !privateKeyScopeMatches(existingSet.record.manifest.privateKey, scope)
      ) {
        throw new Error('Existing imported Wallet credential source is inconsistent')
      }
      if (selection !== undefined && nearKeyType !== undefined) {
        await this.rememberSelectedNearAccount({
          network: input.network,
          keyDomainId,
          storageAccountId: entityIdFromSuffix(identityHash.slice(0, 32), 'account', '0'),
          nearAccountId: selection,
          derived,
          nearKeyType
        })
      }
      await this.reconcileImplicitNearAccountsNow(input.network)
      const activeAfterReconcile = await this.options.storageRepository.getActivePointer()
      const reconciled = activeAfterReconcile
        ? await this.options.storageRepository.getSnapshot(activeAfterReconcile.generationId)
        : null
      if (!reconciled) throw new Error('Active Storage V2 generation is missing')
      return this.result(
        'already-committed',
        reconciled,
        keyDomainId,
        existingSet.record.transactionId
      )
    }
    if (selection !== undefined) {
      await this.assertSelectedNearAccountImportable(input.network, derived, selection)
    }
    const transactionFingerprint = await sha256(
      JSON.stringify([
        'private-key-provision-v2',
        activePointer?.generationId ?? null,
        keyDomainId,
        input.displayName
      ])
    )
    const transactionId = parseCredentialTransactionId(
      `credential:private-key-v2:${transactionFingerprint}`
    )
    const identity: ProvisioningIdentity = Object.freeze({
      suffix: identityHash.slice(0, 32),
      keyDomainId,
      credentialGenerationId: parseCredentialGenerationId(
        `credential-generation:private-key-v2:${transactionFingerprint}`
      ),
      credentialSetRef: parseCredentialRef(
        `credential-set:private-key-v2:${transactionFingerprint}`
      ),
      engineCredentialRef: parseEngineCredentialRef(
        `credential:private-key-v2:${transactionFingerprint}:multichain`
      )
    })
    const sourceFingerprint = parseStorageV2SourceFingerprint(
      await sha256(`storage-v2:private-key-v2:${transactionFingerprint}`)
    )
    const generationId = parseStorageV2GenerationId(
      `storage-v2:private-key-v2:${sourceFingerprint}`
    )
    const createdAt = this.now()
    const presented =
      selection !== undefined
        ? withSelectedNearAccount(derived, selection)
        : mlDsa
          ? derived
          : withDiscoveredNearAccounts(
              derived,
              await this.lookupNearBinding(input.network, scope, derived)
            )
    const accountId = parseAccountId(entityId(identity, 'account', '0'))
    const firstDerivedAccount = derived[0]
    if (!firstDerivedAccount) throw new Error('Imported private-key Wallet has no public account')
    const anchor = parseChainAccountId(
      entityId(identity, 'chain-account', firstDerivedAccount.chainId)
    )
    const envelope = await authenticatePrivateKeyCredentialEnvelope(
      {
        schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
        transactionId,
        aad: {
          schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
          engine: 'multichain',
          keyDomainId: identity.keyDomainId,
          credentialGenerationId: identity.credentialGenerationId,
          credentialRef: identity.engineCredentialRef,
          formatVersion: PRIVATE_KEY_VAULT_FORMAT_VERSION
        },
        encryptedPayload: encodeVault(vault),
        createdAt
      },
      input.password
    )
    const credentialSet = {
      schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
      transactionId,
      credentialSetRef: identity.credentialSetRef,
      manifest: {
        schemaVersion: CREDENTIAL_SET_SCHEMA_VERSION,
        credentialGenerationId: identity.credentialGenerationId,
        keyDomainId: identity.keyDomainId,
        source: 'private-key' as const,
        privateKey: scope,
        engines: {
          multichain: {
            credentialRef: identity.engineCredentialRef,
            formatVersion: PRIVATE_KEY_VAULT_FORMAT_VERSION,
            verificationAnchorRef: buildChainAccountVerificationAnchorRef(anchor)
          }
        },
        createdAt,
        verifiedAt: createdAt
      }
    }
    let journal: CredentialTransactionJournal = Object.freeze({
      schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
      transactionId,
      operation: 'create',
      targetMetadataGenerationId: generationId,
      transitions: Object.freeze([
        {
          kind: 'provision' as const,
          keyDomainId: identity.keyDomainId,
          targetCredentialGenerationId: identity.credentialGenerationId,
          targetCredentialSetRef: identity.credentialSetRef,
          stagedRefs: Object.freeze([parseCredentialArtifactRef(identity.engineCredentialRef)])
        }
      ]),
      phase: 'staging',
      revision: 0,
      createdAt,
      updatedAt: createdAt
    })
    const staged = await this.options.credentialRepository.stageTransaction(
      journal,
      [envelope],
      [credentialSet]
    )
    if (staged !== 'staged' && staged !== 'already-staged')
      throw new Error(`Private-key credential staging failed: ${staged}`)
    const target = buildSnapshot(
      source,
      identity,
      scope,
      input.displayName,
      presented,
      generationId,
      sourceFingerprint,
      createdAt,
      selection === undefined ? undefined : nearKeyType
    )
    await this.options.storageRepository.stage(target)
    const verified = nextJournal(journal, 'verified', this.now())
    assertAdvanced(
      await this.options.credentialRepository.advanceJournal(verified, journal.revision),
      'Private-key provisioning verification'
    )
    journal = verified
    const committing = nextJournal(journal, 'committing', this.now())
    assertAdvanced(
      await this.options.credentialRepository.advanceJournal(committing, journal.revision),
      'Private-key provisioning commit preparation'
    )
    journal = committing
    const status = await commitCredentialBoundStorageV2Pointer(
      this.options.storageRepository,
      this.options.credentialRepository,
      {
        schemaVersion: STORAGE_V2_SCHEMA_VERSION,
        generationId,
        sourceFingerprint,
        committedAt: Math.max(target.manifest.verifiedAt ?? 0, this.now())
      },
      activePointer?.generationId ?? null,
      transactionId
    )
    if (status !== 'committed') throw new Error(`Private-key provisioning commit failed: ${status}`)
    const committed = nextJournal(journal, 'committed-pending-cleanup', this.now())
    assertAdvanced(
      await this.options.credentialRepository.advanceJournal(committed, journal.revision),
      'Private-key provisioning commit finalization'
    )
    const complete = nextJournal(committed, 'complete', this.now())
    assertAdvanced(
      await this.options.credentialRepository.advanceJournal(complete, committed.revision),
      'Private-key provisioning completion'
    )
    if (selection !== undefined && nearKeyType !== undefined) {
      await this.rememberSelectedNearAccount({
        network: input.network,
        keyDomainId: identity.keyDomainId,
        storageAccountId: accountId,
        nearAccountId: selection,
        derived,
        nearKeyType
      })
    }
    return Object.freeze({
      status: 'committed',
      generationId,
      transactionId,
      keyDomainId: identity.keyDomainId,
      accountId
    })
  }

  reconcileImplicitNearAccounts(network: Network): Promise<ReconcileImportedNearAccountsResult> {
    const result = this.queue
      .catch(() => {})
      .then(() => this.reconcileImplicitNearAccountsNow(network))
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async assertSelectedNearAccountImportable(
    network: Network,
    derived: readonly DerivedPublicAccount[],
    nearAccountId: string
  ): Promise<void> {
    if (this.options.discoverNearAccountCandidates === undefined) return
    const near = derived.find(item => item.addressScheme === 'near')
    if (!near) throw new Error('Imported NEAR private-key account is invalid')
    const parsed = parseNearAnyPublicKey(near.publicKey)
    const discovered = await this.options.discoverNearAccountCandidates({
      network,
      publicKeys: [parsed.publicKey],
      importedAccountIds: new Set<string>()
    })
    if (discovered.namedLookup === 'unavailable') {
      throw new Error('Named accounts could not be loaded.')
    }
    const selected = discovered.candidates.find(candidate => candidate.accountId === nearAccountId)
    if (selected === undefined || selected.fullAccess !== true) {
      throw new Error("Couldn't find any account linked to that private key.")
    }
  }

  private async nearDiscoveryPreview(
    input: PrivateKeyPreviewInput,
    derived: readonly DerivedPublicAccount[],
    scope: PrivateKeyCredentialScope,
    mlDsa: boolean
  ): Promise<PrivateKeyNearDiscovery | null> {
    if (scope.chainFamily !== 'near') return null
    if (!mlDsa && this.options.discoverNearAccountCandidates === undefined) return null
    const near = derived.find(item => item.addressScheme === 'near')
    if (!near) throw new Error('Imported NEAR private-key account is invalid')
    const parsed = parseNearAnyPublicKey(near.publicKey)
    const nearKeyType: NearPrivateKeyType = mlDsa ? 'ml-dsa-65' : 'ed25519'
    const implicitAccountId =
      parsed.scheme === 'ed25519' ? nearImplicitAccountIdFromPublicKey(parsed.publicKey) : null
    if (this.options.discoverNearAccountCandidates === undefined) {
      return Object.freeze({
        nearKeyType,
        implicitAccountId,
        truncated: false,
        namedLookup: 'ready',
        accounts: Object.freeze([])
      })
    }
    const discovered = await this.options.discoverNearAccountCandidates({
      network: input.network,
      publicKeys: [parsed.publicKey],
      importedAccountIds: new Set<string>()
    })
    const imported = await this.importedNearOwners(input.network)
    return Object.freeze({
      nearKeyType,
      implicitAccountId,
      truncated: discovered.truncated,
      namedLookup: discovered.namedLookup,
      accounts: Object.freeze(
        discovered.candidates.map(candidate => {
          const owner = imported.get(candidate.accountId)
          return Object.freeze({
            accountId: candidate.accountId,
            kind: candidate.kind,
            balanceYocto: candidate.balanceYocto,
            keySchemes: candidate.keySchemes,
            fullAccess: candidate.fullAccess,
            alreadyImported: owner !== undefined,
            ...(owner === undefined
              ? {}
              : { existingWalletId: owner.walletId, existingAccountId: owner.accountId })
          })
        })
      )
    })
  }

  private async importedNearOwners(
    network: Network
  ): Promise<ReadonlyMap<string, ImportedNearAccountOwner>> {
    const pointer = await this.options.storageRepository.getActivePointer()
    if (!pointer) return new Map()
    const source = await this.options.storageRepository.getSnapshot(pointer.generationId)
    if (!source) return new Map()
    const pins =
      network === 'mainnet' && this.options.listNearIdentityPins
        ? await this.options.listNearIdentityPins()
        : []
    return indexImportedNearAccounts({
      liveAccounts: liveNearAccountsFromSnapshot(
        source,
        parseChainId(getNearNetworkConfig(network).chainId).id
      ),
      pins
    }).owners
  }

  private async rememberSelectedNearAccount(input: {
    readonly network: Network
    readonly keyDomainId: string
    readonly storageAccountId: string
    readonly nearAccountId: string
    readonly derived: readonly DerivedPublicAccount[]
    readonly nearKeyType: NearPrivateKeyType
  }): Promise<void> {
    const account = input.derived.find(item => item.addressScheme === 'near')
    if (!account) throw new Error('Imported NEAR private-key account is invalid')
    const parsed = parseNearAnyPublicKey(account.publicKey)
    const implicitAddress =
      parsed.scheme === 'ed25519' ? nearImplicitAccountIdFromPublicKey(parsed.publicKey) : null
    if (this.options.nearAccessKeys) {
      const chainId = parseNearAccessKeyChainId(getNearNetworkConfig(input.network).chainId)
      await this.options.nearAccessKeys.save({
        walletId: input.keyDomainId,
        accountId: input.storageAccountId,
        chainId,
        nearAccountId: input.nearAccountId,
        scheme: parsed.scheme,
        publicKey: parsed.publicKey,
        ...(parsed.scheme === 'ml-dsa-65' ? { publicKeyHash: parsed.publicKeyHash } : {}),
        signer: { kind: 'account' }
      })
      await this.options.nearAccessKeys.setPrimary(
        input.keyDomainId,
        input.storageAccountId,
        chainId,
        parsed.publicKey
      )
    }
    if (input.network === 'mainnet' && this.options.writeNearIdentityPin) {
      await this.options.writeNearIdentityPin({
        walletId: input.keyDomainId,
        accountId: input.storageAccountId,
        address: input.nearAccountId,
        implicitAddress
      })
    }
  }

  private async lookupNearBinding(
    network: Network,
    scope: PrivateKeyCredentialScope,
    derived: readonly DerivedPublicAccount[]
  ): Promise<NearAccountDiscoveryResult | null> {
    if (scope.chainFamily !== 'near') return null
    const nearAccounts = derived.filter(item => item.addressScheme === 'near')
    const account = nearAccounts[0]
    if (nearAccounts.length !== 1 || account === undefined) {
      throw new Error('Imported NEAR private-key account is invalid')
    }
    const implicitAccountId = nearImplicitAccountIdFromPublicKey(account.publicKey)
    if (account.address !== implicitAccountId) {
      throw new Error('Imported NEAR private-key account is invalid')
    }
    try {
      const discovered = await this.discoverNearAccounts({
        network,
        publicKey: account.publicKey
      })
      if (discovered.implicitAccountId !== implicitAccountId) {
        throw new Error('Imported NEAR private-key account is invalid')
      }
      return discovered
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Imported NEAR private-key account is invalid'
      ) {
        throw error
      }
      console.warn(
        'NEAR named account discovery failed; the implicit account remains available for retry',
        error
      )
      return null
    }
  }

  private async reconcileImplicitNearAccountsNow(
    network: Network
  ): Promise<ReconcileImportedNearAccountsResult> {
    for (let attempt = 0; attempt < MAX_NEAR_RECONCILE_ATTEMPTS; attempt += 1) {
      const pointer = await this.options.storageRepository.getActivePointer()
      if (!pointer) {
        return Object.freeze({ status: 'unchanged', upgradedAccounts: 0 })
      }
      const source = await this.options.storageRepository.getSnapshot(pointer.generationId)
      if (!source) throw new Error('Active Storage V2 generation is missing')
      const upgrades = await this.collectImplicitNearUpgrades(source, network)
      if (upgrades.length === 0) {
        return Object.freeze({ status: 'unchanged', upgradedAccounts: 0 })
      }
      const committed = await this.commitNearUpgrades(source, pointer.generationId, upgrades)
      if (committed === 'committed') {
        await this.emitNearIdentityChanges(upgrades)
        return Object.freeze({ status: 'synchronized', upgradedAccounts: upgrades.length })
      }
      if (committed === 'retry') continue
      throw new Error(`Imported NEAR account update failed: ${committed}`)
    }
    throw new Error('Imported NEAR account update changed concurrently too many times')
  }

  private async collectImplicitNearUpgrades(
    source: StorageV2Snapshot,
    network: Network
  ): Promise<readonly NearIdentityUpgrade[]> {
    const nearChainId = parseChainId(getNearNetworkConfig(network).chainId).id
    const upgrades: NearIdentityUpgrade[] = []
    for (const keyDomain of source.keyDomains) {
      if (keyDomain.source.kind !== 'private-key' || keyDomain.source.chainFamily !== 'near') {
        continue
      }
      const chainAccount = source.chainAccounts.find(
        item => item.scope.keyDomainId === keyDomain.id && item.scope.chainId === nearChainId
      )
      if (!chainAccount || chainAccount.identity.kind !== 'account-identifier') continue
      const selectedImport = keyDomain.source.nearKeyType !== undefined
      if (network === 'mainnet' && this.options.readNearIdentityPin) {
        const pin = await this.options.readNearIdentityPin({
          walletId: keyDomain.id,
          accountId: chainAccount.scope.accountId
        })
        if (pin) {
          const pinnedUpgrade = pinnedNearUpgrade(chainAccount, keyDomain.id, nearChainId, pin)
          if (pinnedUpgrade) upgrades.push(pinnedUpgrade)
          continue
        }
      }
      if (selectedImport) continue
      if (!/^[0-9a-f]{64}$/.test(chainAccount.identity.value)) continue
      let publicKey: string
      try {
        publicKey = nearPublicKeyFromImplicitAccountId(chainAccount.identity.value)
      } catch (error) {
        console.warn(
          `${formatWalletLogPrefix('Wallet', keyDomain.id)} NEAR implicit account could not be reconciled`,
          error
        )
        continue
      }
      let discovered: NearAccountDiscoveryResult
      try {
        discovered = await this.discoverNearAccounts({ network, publicKey })
      } catch (error) {
        console.warn(
          `${formatWalletLogPrefix('Wallet', keyDomain.id)} NEAR named account discovery failed; using the implicit account`,
          error
        )
        continue
      }
      if (
        discovered.implicitAccountId !== chainAccount.identity.value ||
        discovered.primaryAccountId === discovered.implicitAccountId ||
        !discovered.accountIds.includes(discovered.primaryAccountId) ||
        !discovered.accountIds.includes(discovered.implicitAccountId) ||
        new Set(discovered.accountIds).size !== discovered.accountIds.length
      ) {
        continue
      }
      upgrades.push({
        chainAccountId: chainAccount.id,
        keyDomainId: keyDomain.id,
        accountId: chainAccount.scope.accountId,
        previousIdentity: chainAccount.identity.value,
        primaryAccountId: parseNearAccountId(discovered.primaryAccountId),
        accountIds: discovered.accountIds.map(accountId => parseNearAccountId(accountId)),
        suffix: privateKeyIdentitySuffix(keyDomain.id),
        chainId: nearChainId
      })
    }
    return upgrades
  }

  private async commitNearUpgrades(
    source: StorageV2Snapshot,
    expectedGenerationId: StorageV2Snapshot['manifest']['generationId'],
    upgrades: readonly NearIdentityUpgrade[]
  ): Promise<'committed' | 'retry' | string> {
    const byChainAccount = new Map(upgrades.map(item => [item.chainAccountId, item]))
    const nextChainAccounts = source.chainAccounts.map(account => {
      const upgrade = byChainAccount.get(account.id)
      if (!upgrade) return account
      return {
        ...account,
        identity: { kind: 'account-identifier' as const, value: upgrade.primaryAccountId }
      }
    })
    const replaced = new Set(byChainAccount.keys())
    const nextAddresses = [
      ...source.addresses.filter(address => !replaced.has(address.chainAccountId)),
      ...upgrades.flatMap(upgrade =>
        upgrade.accountIds.map(accountId => ({
          id: parseAddressId(
            entityIdFromSuffix(
              upgrade.suffix,
              'address',
              upgrade.accountIds.length > 1
                ? `${upgrade.chainId}:near:${accountId}`
                : `${upgrade.chainId}:near`
            )
          ),
          chainAccountId: upgrade.chainAccountId,
          value: accountId,
          scheme: 'near' as const,
          purpose:
            accountId === upgrade.primaryAccountId ? ('identity' as const) : ('receive' as const),
          derivation: { scheme: 'imported' as const, path: 'm' },
          rotatable: false,
          preferredForReceive: accountId === upgrade.primaryAccountId,
          privacy: 'transparent' as const,
          walletCompatibility: 'broad' as const
        }))
      )
    ]
    const sourceFingerprint = parseStorageV2SourceFingerprint(
      await sha256(
        JSON.stringify({
          schema: 'imported-near-account-v1',
          sourceGenerationId: source.manifest.generationId,
          accounts: upgrades.map(item => [
            item.chainAccountId,
            item.primaryAccountId,
            item.accountIds
          ])
        })
      )
    )
    const generationId = parseStorageV2GenerationId(
      `storage-v2:imported-near-accounts:${sourceFingerprint}`
    )
    const timestamp = Math.max(source.manifest.verifiedAt ?? 0, this.now())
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
    let status: string
    try {
      status = await commitCredentialBoundStorageV2Pointer(
        this.options.storageRepository,
        this.options.credentialRepository,
        {
          schemaVersion: STORAGE_V2_SCHEMA_VERSION,
          generationId,
          sourceFingerprint,
          committedAt: timestamp
        },
        expectedGenerationId
      )
    } catch (error) {
      if (
        (await this.options.storageRepository.getActivePointer())?.generationId === generationId
      ) {
        return 'committed'
      }
      await this.options.storageRepository.discardUncommittedGeneration(generationId)
      throw error
    }
    if (status === 'committed') return 'committed'
    if (status === 'active-generation-changed') {
      const active = await this.options.storageRepository.getActivePointer()
      if (active?.generationId === generationId) return 'committed'
      await this.options.storageRepository.discardUncommittedGeneration(generationId)
      return 'retry'
    }
    await this.options.storageRepository.discardUncommittedGeneration(generationId)
    return status
  }

  private result(
    status: PrivateKeyProvisioningResult['status'],
    snapshot: StorageV2Snapshot,
    keyDomainId: ProvisioningIdentity['keyDomainId'],
    transactionId: string
  ): PrivateKeyProvisioningResult {
    const account = snapshot.accounts.find(item => item.keyDomainId === keyDomainId)
    if (!account) throw new Error('Imported private-key Account is missing')
    return Object.freeze({
      status,
      generationId: snapshot.manifest.generationId,
      transactionId,
      keyDomainId,
      accountId: account.id
    })
  }

  private async emitNearIdentityChanges(upgrades: readonly NearIdentityUpgrade[]): Promise<void> {
    const notify = this.options.onNearIdentityChanged
    if (!notify) return
    const seen = new Set<string>()
    for (const upgrade of upgrades) {
      if (upgrade.previousIdentity === upgrade.primaryAccountId) continue
      const key = `${upgrade.keyDomainId}:${upgrade.accountId}`
      if (seen.has(key)) continue
      seen.add(key)
      await notify({ keyDomainId: upgrade.keyDomainId, accountId: upgrade.accountId })
    }
  }
}
