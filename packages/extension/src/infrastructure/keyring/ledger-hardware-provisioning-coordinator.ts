import { Buffer } from 'buffer'
import { HDKey } from '@scure/bip32'
import { networks, payments } from 'bitcoinjs-lib'
import { retainLedgerConfidentialPrincipal } from '@/core/keyring/domain/hardware-credential'
import {
  parseAccountId,
  parseAccountIndex,
  parseAddressId,
  parseChainAccountId,
  type Address,
  type ChainAccount
} from '@/core/accounts/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import { isNearImplicitAccountId } from '@/core/chains/near/identifiers'
import {
  buildChainAccountVerificationAnchorRef,
  commitCredentialBoundStorageV2Pointer
} from '@/core/keyring/application'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { assertDiscoverableEvmPath } from '@/core/wallet/hardware-incognito-path'
import {
  CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
  CREDENTIAL_SET_SCHEMA_VERSION,
  hardwareCredentialMetadataEquals,
  parseCredentialGenerationId,
  parseCredentialRef,
  parseEngineCredentialRef,
  parseKeyDomainId,
  type HardwareCredentialMetadata
} from '@/core/keyring/domain'
import {
  findLedgerPublicAccount,
  ledgerNearChainIdentity,
  ledgerNewAccountDisplayName,
  ledgerPublicAccountEquals,
  ledgerPublicAccountIdentity,
  parseLedgerMultichainHardwareCredential,
  type LedgerMultichainHardwareCredential,
  type LedgerPublicAccount
} from '@/core/wallet/ledger-hardware-credential'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import {
  getEvmNetworkConfig,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import type { AccountAddresses, Network } from '@/types'
import { bytesToHex } from '@/lib/bytes'
import {
  readActiveLedgerHardwareCredential,
  recoverActiveIncognitoCommit
} from './active-hardware-credential-inventory'
import {
  authenticateHardwareCredentialEnvelope,
  unwrapHardwareCredentialEnvelope
} from './credential-envelope-authentication'
import { assertAdvanced, nextJournal } from './migration/credential-password-change-support'
import { readHardwareCredentialEnvelope } from './migration/hardware-credential-password-change'
import {
  decodeV1EncryptedCredentialEnvelope,
  encodeV1EncryptedCredentialEnvelope
} from './migration/v1-credential-envelope'
import {
  parseCredentialArtifactRef,
  parseCredentialTransactionId,
  parseStorageV2GenerationId,
  parseStorageV2Snapshot,
  parseStorageV2SourceFingerprint
} from '@/infrastructure/persistence/schema'
import { CREDENTIAL_REPOSITORY_SCHEMA_VERSION } from '@/core/keyring/ports/credential-repository-types'
import { STORAGE_V2_SCHEMA_VERSION, type StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type { StorageV2Repository } from '@/core/storage/storage-v2-repository'

export interface LedgerHardwareProvisioningInput {
  readonly credential: LedgerMultichainHardwareCredential
  readonly displayName: string
  readonly password: string
  readonly network: Network
  readonly evmChainIds?: readonly string[]
  readonly existingKeyDomainId?: string
  readonly anchorProof?: LedgerPublicAccount
  readonly zcashProjection?: Readonly<{
    accountId: string
    accountIndex: number
    addresses: AccountAddresses
  }>
}

export interface LedgerHardwareProvisioningResult {
  readonly status: 'committed' | 'already-committed'
  readonly generationId: string
  readonly transactionId: string
  readonly keyDomainId: string
  readonly accountIds: readonly string[]
}

export interface LedgerHardwareProvisioningCoordinatorOptions {
  readonly credentialRepository: CredentialRepository
  readonly storageRepository: StorageV2Repository
  readonly now?: () => number
}

type CredentialIdentity = Readonly<{
  keyDomainId: ReturnType<typeof parseKeyDomainId>
  suffix: string
  credentialGenerationId: ReturnType<typeof parseCredentialGenerationId>
  credentialSetRef: ReturnType<typeof parseCredentialRef>
  engineCredentialRef: ReturnType<typeof parseEngineCredentialRef>
}>

const encoder = new TextEncoder()
const HARDWARE_FORMAT_VERSION = 3

async function hash(value: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
}

async function ledgerWalletId(credential: LedgerMultichainHardwareCredential) {
  const anchor = credential.accountExport.accounts[0]
  if (!anchor) throw new Error('Ledger public account export is empty')
  const rootHash = await hash(
    JSON.stringify([
      'noir-ledger-public-root-v3',
      anchor.family,
      anchor.derivationPath,
      'ufvk' in anchor ? anchor.ufvk : anchor.publicKey
    ])
  )
  return parseKeyDomainId(`wallet:ledger-v3:${rootHash}`)
}

function ledgerAccountId(suffix: string, index: number) {
  return parseAccountId(`account:ledger-v3:${suffix}:${index}`)
}

async function ledgerSuffix(keyDomainId: string) {
  return keyDomainId.startsWith('wallet:ledger-v3:')
    ? keyDomainId.slice('wallet:ledger-v3:'.length, 'wallet:ledger-v3:'.length + 32)
    : (await hash(keyDomainId)).slice(0, 32)
}

export async function newLedgerZcashIdentity(
  credential: LedgerMultichainHardwareCredential,
  accountIndex: number
) {
  const walletId = await ledgerWalletId(credential)
  return { walletId, accountId: ledgerAccountId(await ledgerSuffix(walletId), accountIndex) }
}

function metadata(credential: LedgerMultichainHardwareCredential): HardwareCredentialMetadata {
  return { vendor: 'ledger', firmwareProfile: 'multi-app', capabilities: credential.capabilities }
}

function publicInventory(credential: LedgerMultichainHardwareCredential): string {
  return JSON.stringify(
    [...credential.accountExport.accounts].sort((a, b) =>
      ledgerPublicAccountIdentity(a).localeCompare(ledgerPublicAccountIdentity(b))
    )
  )
}

function selectedAccounts(
  credential: LedgerMultichainHardwareCredential,
  network: Network
): readonly LedgerPublicAccount[] {
  return credential.accountExport.accounts.filter(
    account => !('network' in account) || account.network === network
  )
}

function chainIdsFor(
  account: LedgerPublicAccount,
  network: Network,
  evmChainIds: readonly string[]
): readonly string[] {
  if (account.family === 'zcash') return [getZcashChainId(network)]
  if (account.family === 'bitcoin') return [getBitcoinChainId(network)]
  if (account.family === 'solana')
    return [getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId]
  if (account.family === 'near') return [getNearNetworkConfig(network).chainId]
  return evmChainIds
}

function bitcoinIdentity(account: Extract<LedgerPublicAccount, { family: 'bitcoin' }>): string {
  const versions =
    account.network === 'testnet' ? { public: 0x043587cf, private: 0x04358394 } : undefined
  const pubkey = HDKey.fromExtendedKey(account.xpub, versions)
    .deriveChild(0)
    .deriveChild(0).publicKey
  if (!pubkey) throw new Error('Ledger Bitcoin xpub cannot derive receive address')
  const address = payments.p2wpkh({
    pubkey: Buffer.from(pubkey),
    network: account.network === 'testnet' ? networks.testnet : networks.bitcoin
  }).address
  if (address !== account.address)
    throw new Error('Ledger Bitcoin receive address does not match xpub')
  return address
}

function delegatedNearImplicitAddress(account: LedgerPublicAccount): string | null {
  if (account.family !== 'near') return null
  if (account.nearAccountId === undefined || account.nearAccountId === account.address) return null
  return account.address
}

function hasStoredNearImplicitAddress(
  addresses: readonly Address[],
  chainAccountId: string,
  implicitAddress: string
): boolean {
  return addresses.some(
    address =>
      address.chainAccountId === chainAccountId &&
      address.scheme === 'near' &&
      address.value === implicitAddress
  )
}

function storedNearImplicitAddresses(
  addresses: readonly Address[],
  chainAccountId: string
): readonly string[] {
  return addresses
    .filter(
      address =>
        address.chainAccountId === chainAccountId &&
        address.scheme === 'near' &&
        isNearImplicitAccountId(address.value)
    )
    .map(address => address.value)
}

function ledgerNearImplicitAddressId(chainAccountId: string) {
  const suffix = chainAccountId.startsWith('chain-account:')
    ? chainAccountId.slice('chain-account:'.length)
    : chainAccountId
  return parseAddressId(`address:${suffix}:implicit`)
}

function namedNearImplicitReceiveAddress(
  chainAccount: Pick<ChainAccount, 'id' | 'derivation'>,
  implicitAddress: string
): Address {
  return {
    id: ledgerNearImplicitAddressId(chainAccount.id),
    chainAccountId: chainAccount.id,
    value: implicitAddress,
    scheme: 'near',
    purpose: 'receive',
    derivation: { scheme: 'slip10', path: chainAccount.derivation.path },
    rotatable: false,
    preferredForReceive: false,
    privacy: 'transparent',
    walletCompatibility: 'broad'
  }
}

function appendNamedNearImplicitAddress(
  addresses: Address[],
  chainAccount: Pick<ChainAccount, 'id' | 'derivation'>,
  account: LedgerPublicAccount
): void {
  const implicitAddress = delegatedNearImplicitAddress(account)
  if (implicitAddress === null) return
  if (hasStoredNearImplicitAddress(addresses, chainAccount.id, implicitAddress)) return
  addresses.push(namedNearImplicitReceiveAddress(chainAccount, implicitAddress))
}

function verifyPriorAccounts(
  prior: Awaited<ReturnType<typeof readActiveLedgerHardwareCredential>>,
  incoming: LedgerMultichainHardwareCredential,
  proof: LedgerPublicAccount | undefined,
  snapshot: StorageV2Snapshot,
  keyDomainId: string
): void {
  if (!proof) throw new Error('A fresh Ledger anchor export is required to extend this Wallet')
  const candidate = incoming.accountExport.accounts.find(
    account => ledgerPublicAccountIdentity(account) === ledgerPublicAccountIdentity(proof)
  )
  if (!candidate || !ledgerPublicAccountEquals(candidate, proof)) {
    throw new Error('Ledger anchor proof does not match the submitted account export')
  }
  if (prior.accountExport.protocol === 'ledger-accounts-v1') {
    for (const oldAccount of prior.accountExport.accounts) {
      const current = incoming.accountExport.accounts.find(
        account => ledgerPublicAccountIdentity(account) === ledgerPublicAccountIdentity(oldAccount)
      )
      if (!current || !ledgerPublicAccountEquals(current, oldAccount)) {
        throw new Error('Existing Ledger public accounts cannot be removed or changed')
      }
    }
    const oldAnchor = prior.accountExport.accounts.find(
      account => ledgerPublicAccountIdentity(account) === ledgerPublicAccountIdentity(proof)
    )
    if (!oldAnchor || !ledgerPublicAccountEquals(oldAnchor, proof)) {
      throw new Error('Ledger anchor does not match the active credential')
    }
  } else {
    const old = prior.accountExport
    if (
      proof.family !== 'zcash' ||
      proof.ufvk !== old.ufvk ||
      proof.accountHdIndex !== old.accountHdIndex
    ) {
      throw new Error('Ledger Zcash anchor does not match the active credential')
    }
    const account = snapshot.accounts.find(
      item => item.keyDomainId === keyDomainId && item.accountIndex === proof.accountIndex
    )
    if (!account) throw new Error('Retained Ledger Zcash account is missing')
  }
}

export function appendHardwareZcashProjection(
  chainAccounts: StorageV2Snapshot['chainAccounts'][number][],
  addresses: StorageV2Snapshot['addresses'][number][],
  input: {
    namespace: string
    keyDomainId: ReturnType<typeof parseKeyDomainId>
    accountId: ReturnType<typeof parseAccountId>
    network: Network
    derivationPath: string
    addresses: AccountAddresses
    timestamp: number
  }
) {
  const { namespace, keyDomainId, accountId, network, derivationPath, timestamp } = input
  if (!input.addresses.fullUnified || !input.addresses.shielded || !input.addresses.transparent) {
    throw new Error('Zcash hardware account requires a verified wallet projection')
  }
  const chainAccountId = parseChainAccountId(`chain-account:${namespace}`)
  const derivation = { scheme: 'zip32-unified', path: derivationPath }
  chainAccounts.push({
    id: chainAccountId,
    scope: {
      keyDomainId,
      accountId,
      chainId: parseChainId(getZcashChainId(network)).id
    },
    derivation,
    identity: { kind: 'account-identifier', value: input.addresses.fullUnified },
    createdAt: timestamp
  })
  addresses.push(
    {
      id: parseAddressId(`address:${namespace}:identity`),
      chainAccountId,
      value: input.addresses.fullUnified,
      scheme: 'zcash-full-unified',
      purpose: 'identity',
      derivation,
      rotatable: false,
      preferredForReceive: false,
      privacy: 'mixed',
      walletCompatibility: 'limited'
    },
    {
      id: parseAddressId(`address:${namespace}:shielded`),
      chainAccountId,
      value: input.addresses.shielded,
      scheme: 'zcash-shielded-unified',
      purpose: 'receive',
      rotatable: true,
      preferredForReceive: true,
      privacy: 'shielded',
      walletCompatibility: 'limited'
    },
    {
      id: parseAddressId(`address:${namespace}:transparent`),
      chainAccountId,
      value: input.addresses.transparent,
      scheme: 'zcash-transparent-p2pkh',
      purpose: 'receive',
      rotatable: false,
      preferredForReceive: false,
      privacy: 'transparent',
      walletCompatibility: 'broad'
    }
  )
}

function buildSnapshot(
  source: StorageV2Snapshot | null,
  identity: CredentialIdentity,
  credential: LedgerMultichainHardwareCredential,
  displayName: string,
  network: Network,
  evmChainIds: readonly string[],
  zcashProjection: LedgerHardwareProvisioningInput['zcashProjection'],
  generationId: ReturnType<typeof parseStorageV2GenerationId>,
  sourceFingerprint: ReturnType<typeof parseStorageV2SourceFingerprint>,
  timestamp: number
): StorageV2Snapshot {
  const selected = selectedAccounts(credential, network)
  const sourceDomain = source?.keyDomains.find(item => item.id === identity.keyDomainId)
  const suffix = identity.suffix
  const accounts = [...(source?.accounts ?? [])]
  const chainAccounts = [...(source?.chainAccounts ?? [])]
  const addresses = [...(source?.addresses ?? [])]
  const indexes = [...new Set(selected.map(account => account.accountIndex))].sort((a, b) => a - b)
  for (const index of indexes) {
    if (
      !accounts.some(
        account => account.keyDomainId === identity.keyDomainId && account.accountIndex === index
      )
    ) {
      accounts.push({
        id: ledgerAccountId(suffix, index),
        keyDomainId: identity.keyDomainId,
        accountIndex: parseAccountIndex(index),
        displayName: ledgerNewAccountDisplayName(
          index,
          selected.filter(account => account.accountIndex === index),
          {
            requestedName: displayName,
            importAccounts: selected
          }
        ),
        createdAt: timestamp
      })
    }
  }
  for (const account of selected) {
    const owner = accounts.find(
      item =>
        item.keyDomainId === identity.keyDomainId && item.accountIndex === account.accountIndex
    )
    if (!owner) throw new Error('Ledger account projection is missing')
    if (account.family === 'zcash') {
      if (
        !chainAccounts.some(
          item =>
            item.scope.accountId === owner.id && item.scope.chainId === getZcashChainId(network)
        )
      ) {
        if (
          !zcashProjection ||
          zcashProjection.accountId !== owner.id ||
          zcashProjection.accountIndex !== account.accountIndex
        ) {
          throw new Error('Zcash Ledger account requires a verified wallet projection')
        }
        appendHardwareZcashProjection(chainAccounts, addresses, {
          namespace: `ledger-v3:${suffix}:${account.accountIndex}:zcash:${getZcashChainId(network)}`,
          keyDomainId: identity.keyDomainId,
          accountId: owner.id,
          network,
          derivationPath: account.derivationPath,
          addresses: zcashProjection.addresses,
          timestamp
        })
      }
      continue
    }
    const address =
      account.family === 'bitcoin'
        ? bitcoinIdentity(account)
        : account.family === 'near'
          ? ledgerNearChainIdentity(account)
          : account.address
    const projectedPath =
      account.family === 'bitcoin' ? `${account.derivationPath}/0/0` : account.derivationPath
    for (const rawChainId of chainIdsFor(account, network, evmChainIds)) {
      const chainId = parseChainId(rawChainId).id
      const prior = chainAccounts.find(
        item => item.scope.accountId === owner.id && item.scope.chainId === chainId
      )
      if (prior) {
        if (
          prior.scope.keyDomainId !== identity.keyDomainId ||
          prior.identity.value !== address ||
          prior.derivation.path !== projectedPath
        ) {
          throw new Error('Existing Ledger chain account projection changed')
        }
        appendNamedNearImplicitAddress(addresses, prior, account)
        continue
      }
      const tag = `${account.accountIndex}:${account.family}:${chainId}`
      const chainAccountId = parseChainAccountId(`chain-account:ledger-v3:${suffix}:${tag}`)
      const scheme =
        account.family === 'bitcoin'
          ? 'bip84'
          : account.family === 'solana' || account.family === 'near'
            ? 'slip10'
            : 'bip44'
      chainAccounts.push({
        id: chainAccountId,
        scope: { keyDomainId: identity.keyDomainId, accountId: owner.id, chainId },
        derivation: { scheme, path: projectedPath },
        identity: { kind: 'account-identifier', value: address },
        createdAt: timestamp
      })
      addresses.push({
        id: parseAddressId(`address:ledger-v3:${suffix}:${tag}`),
        chainAccountId,
        value: address,
        scheme: account.family === 'bitcoin' ? 'bitcoin-p2wpkh' : account.family,
        purpose: account.family === 'evm' ? 'identity' : 'receive',
        derivation: { scheme, path: projectedPath },
        rotatable: account.family === 'bitcoin',
        preferredForReceive: true,
        privacy: 'transparent',
        walletCompatibility: 'broad'
      })
      appendNamedNearImplicitAddress(
        addresses,
        { id: chainAccountId, derivation: { scheme, path: projectedPath } },
        account
      )
    }
  }
  const hardwareMetadata = metadata(credential)
  const previousSource = sourceDomain?.source
  const confidentialPrincipal = retainLedgerConfidentialPrincipal(
    previousSource?.kind === 'hardware' ? (previousSource.confidentialPrincipal ?? null) : null,
    sourceDomain === undefined
      ? null
      : previousSource?.kind === 'hardware'
        ? previousSource.capabilities
        : [],
    hardwareMetadata.capabilities
  )
  const hardwareSource = {
    kind: 'hardware' as const,
    ...hardwareMetadata,
    ...(confidentialPrincipal === null ? {} : { confidentialPrincipal })
  }
  const keyDomain = sourceDomain
    ? {
        ...sourceDomain,
        credentialRef: identity.credentialSetRef,
        source: hardwareSource
      }
    : {
        id: identity.keyDomainId,
        credentialRef: identity.credentialSetRef,
        source: hardwareSource,
        displayName,
        createdAt: timestamp
      }
  const keyDomains = sourceDomain
    ? source!.keyDomains.map(item => (item.id === identity.keyDomainId ? keyDomain : item))
    : [...(source?.keyDomains ?? []), keyDomain]
  const activeAccount = source?.manifest.activeAccount ?? {
    keyDomainId: identity.keyDomainId,
    accountId: accounts.find(account => account.keyDomainId === identity.keyDomainId)?.id
  }
  if (!activeAccount.accountId) throw new Error('Ledger account projection is empty')
  return parseStorageV2Snapshot({
    manifest: {
      schemaVersion: STORAGE_V2_SCHEMA_VERSION,
      generationId,
      status: 'verified',
      sourceFingerprint,
      mainKeyDomainId: source?.manifest.mainKeyDomainId ?? identity.keyDomainId,
      activeAccount,
      counts: {
        keyDomains: keyDomains.length,
        accounts: accounts.length,
        chainAccounts: chainAccounts.length,
        addresses: addresses.length
      },
      createdAt: timestamp,
      verifiedAt: timestamp
    },
    keyDomains,
    accounts,
    chainAccounts,
    addresses
  })
}

const LEDGER_NEAR_IMPLICIT_REPAIR_ATTEMPTS = 3

export interface RepairLedgerNamedNearImplicitAddressesInput {
  readonly storageRepository: StorageV2Repository
  readonly credentialRepository: CredentialRepository
  readonly password: string
  readonly now?: () => number
}

export interface RepairLedgerNamedNearImplicitAddressesResult {
  readonly generationId: string | null
  readonly repaired: boolean
}

function ledgerNearDomainIds(snapshot: StorageV2Snapshot): ReadonlySet<string> {
  return new Set(
    snapshot.keyDomains
      .filter(domain => domain.source.kind === 'hardware' && domain.source.vendor === 'ledger')
      .map(domain => domain.id)
  )
}

function isLedgerNearAccount(
  chainAccount: ChainAccount,
  ledgerDomainIds: ReadonlySet<string>
): boolean {
  return (
    ledgerDomainIds.has(chainAccount.scope.keyDomainId) &&
    chainAccount.scope.chainId.startsWith('near:') &&
    chainAccount.identity.kind === 'account-identifier'
  )
}

export function storageNeedsLedgerNamedNearImplicitRepair(snapshot: StorageV2Snapshot): boolean {
  const ledgerDomainIds = ledgerNearDomainIds(snapshot)
  return snapshot.chainAccounts.some(chainAccount => {
    if (!isLedgerNearAccount(chainAccount, ledgerDomainIds)) return false
    if (isNearImplicitAccountId(chainAccount.identity.value)) return false
    return storedNearImplicitAddresses(snapshot.addresses, chainAccount.id).length === 0
  })
}

function ledgerNamedNearAccountsMissingImplicit(
  snapshot: StorageV2Snapshot
): readonly ChainAccount[] {
  const ledgerDomainIds = ledgerNearDomainIds(snapshot)
  return snapshot.chainAccounts.filter(chainAccount => {
    if (!isLedgerNearAccount(chainAccount, ledgerDomainIds)) return false
    const stored = storedNearImplicitAddresses(snapshot.addresses, chainAccount.id)
    if (!isNearImplicitAccountId(chainAccount.identity.value)) return stored.length === 0
    // Ordinary implicit stores only its identity. A bound implicit that lost the
    // derived address stores only the bound identity. Repair reads the credential
    // and skips the ordinary account.
    return stored.every(address => address === chainAccount.identity.value)
  })
}

export async function repairLedgerNamedNearImplicitAddresses(
  input: RepairLedgerNamedNearImplicitAddressesInput
): Promise<RepairLedgerNamedNearImplicitAddressesResult> {
  const now = input.now ?? Date.now
  for (let attempt = 0; attempt < LEDGER_NEAR_IMPLICIT_REPAIR_ATTEMPTS; attempt += 1) {
    const pointer = await input.storageRepository.getActivePointer()
    if (!pointer) return Object.freeze({ generationId: null, repaired: false })
    const source = await readActiveStorageV2Snapshot(input.storageRepository)
    if (!source) return Object.freeze({ generationId: null, repaired: false })
    const missing = ledgerNamedNearAccountsMissingImplicit(source)
    if (missing.length === 0) {
      return Object.freeze({ generationId: source.manifest.generationId, repaired: false })
    }

    const credentials = new Map<string, LedgerMultichainHardwareCredential>()
    const nextAddresses = [...source.addresses]
    const appendedIds: string[] = []
    for (const chainAccount of missing) {
      const owner = source.accounts.find(account => account.id === chainAccount.scope.accountId)
      if (!owner) throw new Error('Ledger NEAR account projection is missing')
      let credential = credentials.get(chainAccount.scope.keyDomainId)
      if (!credential) {
        const stored = await readActiveLedgerHardwareCredential(
          input.credentialRepository,
          source,
          chainAccount.scope.keyDomainId,
          input.password
        )
        credential = parseLedgerMultichainHardwareCredential(stored)
        credentials.set(chainAccount.scope.keyDomainId, credential)
      }
      const exported = findLedgerPublicAccount(credential, {
        family: 'near',
        accountIndex: owner.accountIndex,
        derivationPath: chainAccount.derivation.path
      })
      if (!exported) throw new Error('Ledger NEAR credential account is missing')
      if (ledgerNearChainIdentity(exported) !== chainAccount.identity.value) {
        throw new Error('Existing Ledger chain account projection changed')
      }
      const implicitAddress = delegatedNearImplicitAddress(exported)
      if (implicitAddress === null) continue
      if (!isNearImplicitAccountId(implicitAddress)) {
        throw new Error('Ledger named NEAR account is missing its implicit address')
      }
      if (hasStoredNearImplicitAddress(nextAddresses, chainAccount.id, implicitAddress)) continue
      const address = namedNearImplicitReceiveAddress(chainAccount, implicitAddress)
      nextAddresses.push(address)
      appendedIds.push(address.id)
    }
    if (appendedIds.length === 0) {
      return Object.freeze({ generationId: source.manifest.generationId, repaired: false })
    }

    const sourceFingerprint = parseStorageV2SourceFingerprint(
      await hash(
        JSON.stringify({
          schema: 'ledger-near-implicit-repair-v1',
          sourceGenerationId: pointer.generationId,
          addresses: appendedIds
        })
      )
    )
    const generationId = parseStorageV2GenerationId(
      `storage-v2:ledger-near-implicit:${sourceFingerprint}`
    )
    const timestamp = Math.max(source.manifest.verifiedAt ?? 0, pointer.committedAt, now())
    const target = parseStorageV2Snapshot({
      manifest: {
        ...source.manifest,
        generationId,
        sourceFingerprint,
        counts: {
          keyDomains: source.keyDomains.length,
          accounts: source.accounts.length,
          chainAccounts: source.chainAccounts.length,
          addresses: nextAddresses.length
        },
        createdAt: timestamp,
        verifiedAt: timestamp
      },
      keyDomains: source.keyDomains,
      accounts: source.accounts,
      chainAccounts: source.chainAccounts,
      addresses: nextAddresses
    })
    await input.storageRepository.stage(target)
    let status
    try {
      status = await commitCredentialBoundStorageV2Pointer(
        input.storageRepository,
        input.credentialRepository,
        {
          schemaVersion: STORAGE_V2_SCHEMA_VERSION,
          generationId,
          sourceFingerprint,
          committedAt: timestamp
        },
        pointer.generationId
      )
    } catch (error) {
      if ((await input.storageRepository.getActivePointer())?.generationId === generationId) {
        return Object.freeze({ generationId, repaired: true })
      }
      await input.storageRepository.discardUncommittedGeneration(generationId)
      throw error
    }
    if (status === 'committed') {
      return Object.freeze({ generationId, repaired: true })
    }
    if (status !== 'active-generation-changed') {
      await input.storageRepository.discardUncommittedGeneration(generationId)
      throw new Error(`Ledger named NEAR implicit address repair failed: ${status}`)
    }
    const active = await input.storageRepository.getActivePointer()
    if (active?.generationId === generationId) {
      return Object.freeze({ generationId, repaired: true })
    }
    await input.storageRepository.discardUncommittedGeneration(generationId)
  }
  throw new Error('Ledger named NEAR implicit address repair changed concurrently too many times')
}

export class LedgerHardwareProvisioningCoordinator {
  private readonly now: () => number
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly options: LedgerHardwareProvisioningCoordinatorOptions) {
    this.now = options.now ?? Date.now
  }

  provision(input: LedgerHardwareProvisioningInput): Promise<LedgerHardwareProvisioningResult> {
    const result = this.queue.catch(() => {}).then(() => this.run(input))
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async run(
    input: LedgerHardwareProvisioningInput
  ): Promise<LedgerHardwareProvisioningResult> {
    let credential = parseLedgerMultichainHardwareCredential(input.credential)
    if (credential.incognitoBindings) throw new Error('Cannot import Incognito bindings')
    if (
      typeof input.password !== 'string' ||
      !input.password ||
      encoder.encode(input.password).length > 1024 * 1024
    ) {
      throw new Error('Invalid Ledger Wallet password')
    }
    if (
      !input.displayName ||
      input.displayName.length > 128 ||
      input.displayName.trim() !== input.displayName
    ) {
      throw new Error('Invalid Ledger Wallet name')
    }
    const defaultEvm = parseChainId(getEvmNetworkConfig(input.network).chainId).id
    const evmChainIds = [
      ...new Set((input.evmChainIds ?? [defaultEvm]).map(value => parseChainId(value).id))
    ]
    if (!evmChainIds.includes(defaultEvm) || evmChainIds.some(id => !id.startsWith('eip155:'))) {
      throw new Error('Ledger provisioning requires the active EVM catalog')
    }
    const activePointer = await this.options.storageRepository.getActivePointer()
    const source = activePointer
      ? await this.options.storageRepository.getSnapshot(activePointer.generationId)
      : null
    if (
      activePointer &&
      (!source ||
        source.manifest.status !== 'verified' ||
        source.manifest.generationId !== activePointer.generationId ||
        source.manifest.sourceFingerprint !== activePointer.sourceFingerprint)
    ) {
      throw new Error('Active Storage V2 generation is invalid')
    }
    if (source) {
      await recoverActiveIncognitoCommit(this.options.credentialRepository, source, input.password)
    }
    const keyDomainId = input.existingKeyDomainId
      ? parseKeyDomainId(input.existingKeyDomainId)
      : await ledgerWalletId(credential)
    const existing = source?.keyDomains.find(item => item.id === keyDomainId)
    if (
      input.existingKeyDomainId &&
      (!existing || existing.source.kind !== 'hardware' || existing.source.vendor !== 'ledger')
    ) {
      throw new Error('Existing Ledger Wallet was not found')
    }
    if (!input.existingKeyDomainId && existing && source) {
      const old = await readActiveLedgerHardwareCredential(
        this.options.credentialRepository,
        source,
        keyDomainId,
        input.password
      )
      if (old.schemaVersion !== 3 || publicInventory(old) !== publicInventory(credential)) {
        throw new Error('Ledger Wallet already exists')
      }
      const set = await this.options.credentialRepository.getCredentialSet(existing.credentialRef)
      if (!set) throw new Error('Active Ledger CredentialSet is missing')
      return this.result(
        'already-committed',
        await this.snapshotAfterNamedNearRepair(source, input.password),
        keyDomainId,
        set.transactionId
      )
    }
    if (existing && source) {
      const old = await readActiveLedgerHardwareCredential(
        this.options.credentialRepository,
        source,
        keyDomainId,
        input.password
      )
      verifyPriorAccounts(old, credential, input.anchorProof, source, keyDomainId)
      if (old.schemaVersion === 3 && old.incognitoBindings) {
        credential = parseLedgerMultichainHardwareCredential({
          ...credential,
          incognitoBindings: old.incognitoBindings
        })
      }
      if (old.schemaVersion === 3 && publicInventory(old) === publicInventory(credential)) {
        const set = await this.options.credentialRepository.getCredentialSet(existing.credentialRef)
        if (!set) throw new Error('Active Ledger CredentialSet is missing')
        return this.result(
          'already-committed',
          await this.snapshotAfterNamedNearRepair(source, input.password),
          keyDomainId,
          set.transactionId
        )
      }
    }
    for (const account of credential.accountExport.accounts) {
      if (account.family !== 'evm') continue
      const registered = source?.chainAccounts.some(
        item =>
          item.scope.keyDomainId === keyDomainId &&
          item.scope.chainId.startsWith('eip155:') &&
          item.derivation.path === account.derivationPath &&
          item.identity.value.toLowerCase() === account.address.toLowerCase()
      )
      if (!registered) assertDiscoverableEvmPath(account.derivationPath)
    }
    const suffix = await ledgerSuffix(keyDomainId)
    const revisionHash = await hash(
      JSON.stringify([
        'noir-ledger-credential-v3',
        activePointer?.generationId ?? null,
        keyDomainId,
        publicInventory(credential),
        input.network,
        evmChainIds,
        input.zcashProjection ?? null
      ])
    )
    const identity: CredentialIdentity = {
      keyDomainId,
      suffix,
      credentialGenerationId: parseCredentialGenerationId(
        `credential-generation:ledger-v3:${revisionHash}`
      ),
      credentialSetRef: parseCredentialRef(`credential-set:ledger-v3:${revisionHash}`),
      engineCredentialRef: parseEngineCredentialRef(
        `credential:ledger-v3:${revisionHash}:multichain`
      )
    }
    const transactionId = parseCredentialTransactionId(`credential:ledger-v3:${revisionHash}`)
    const sourceFingerprint = parseStorageV2SourceFingerprint(
      await hash(`storage-v2:ledger-v3:${revisionHash}`)
    )
    const generationId = parseStorageV2GenerationId(`storage-v2:ledger-v3:${sourceFingerprint}`)
    let journal = await this.options.credentialRepository.getJournal(transactionId)
    if (journal?.phase === 'failed') throw new Error('Ledger provisioning transaction has failed')
    const createdAt = journal?.createdAt ?? this.now()
    let target = await this.options.storageRepository.getSnapshot(generationId)
    if (!target) {
      target = buildSnapshot(
        source,
        identity,
        credential,
        input.displayName,
        input.network,
        evmChainIds,
        input.zcashProjection,
        generationId,
        sourceFingerprint,
        createdAt
      )
    }
    const anchorChain = target.chainAccounts.find(item => item.scope.keyDomainId === keyDomainId)
    if (!anchorChain) throw new Error('Ledger chain account verification anchor is missing')
    if (!journal) {
      const encrypted = await SecureStorage.encrypt(JSON.stringify(credential), input.password)
      const envelope = await authenticateHardwareCredentialEnvelope(
        {
          schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
          transactionId,
          aad: {
            schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
            engine: 'multichain',
            keyDomainId,
            credentialGenerationId: identity.credentialGenerationId,
            credentialRef: identity.engineCredentialRef,
            formatVersion: HARDWARE_FORMAT_VERSION
          },
          encryptedPayload: encodeV1EncryptedCredentialEnvelope(encrypted),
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
          keyDomainId,
          source: 'hardware' as const,
          hardware: metadata(credential),
          engines: {
            multichain: {
              credentialRef: identity.engineCredentialRef,
              formatVersion: HARDWARE_FORMAT_VERSION,
              verificationAnchorRef: buildChainAccountVerificationAnchorRef(anchorChain.id)
            }
          },
          createdAt,
          verifiedAt: createdAt
        }
      }
      const sourceSet = existing
        ? await this.options.credentialRepository.getCredentialSet(existing.credentialRef)
        : null
      if (existing && !sourceSet) throw new Error('Active Ledger CredentialSet is missing')
      journal = {
        schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
        transactionId,
        operation: existing ? 'migrate' : 'create',
        targetMetadataGenerationId: generationId,
        transitions: [
          existing && sourceSet
            ? {
                kind: 'replace' as const,
                keyDomainId,
                sourceCredentialGenerationId: sourceSet.manifest.credentialGenerationId,
                targetCredentialGenerationId: identity.credentialGenerationId,
                targetCredentialSetRef: identity.credentialSetRef,
                stagedRefs: [parseCredentialArtifactRef(identity.engineCredentialRef)],
                retiredRefs: [
                  parseCredentialArtifactRef(existing.credentialRef),
                  ...Object.values(sourceSet.manifest.engines)
                    .filter(item => item !== undefined)
                    .map(item => parseCredentialArtifactRef(item.credentialRef))
                ]
              }
            : {
                kind: 'provision' as const,
                keyDomainId,
                targetCredentialGenerationId: identity.credentialGenerationId,
                targetCredentialSetRef: identity.credentialSetRef,
                stagedRefs: [parseCredentialArtifactRef(identity.engineCredentialRef)]
              }
        ],
        phase: 'staging',
        revision: 0,
        createdAt,
        updatedAt: createdAt
      }
      const staged = await this.options.credentialRepository.stageTransaction(
        journal,
        [envelope],
        [credentialSet]
      )
      if (staged !== 'staged' && staged !== 'already-staged')
        throw new Error(`Ledger credential staging failed: ${staged}`)
    }
    if (!(await this.options.storageRepository.getSnapshot(generationId))) {
      await this.options.storageRepository.stage(target)
    }
    await this.verifyCredential(identity, credential, input.password, transactionId)
    if (journal.phase === 'staging') {
      const next = nextJournal(journal, 'verified', this.now())
      assertAdvanced(
        await this.options.credentialRepository.advanceJournal(next, journal.revision),
        'Ledger credential verification'
      )
      journal = next
    }
    if (journal.phase === 'verified') {
      const next = nextJournal(journal, 'committing', this.now())
      assertAdvanced(
        await this.options.credentialRepository.advanceJournal(next, journal.revision),
        'Ledger credential commit preparation'
      )
      journal = next
    }
    if (journal.phase === 'committing') {
      const pointer = await this.options.storageRepository.getActivePointer()
      if (pointer?.generationId !== generationId) {
        if ((pointer?.generationId ?? null) !== (activePointer?.generationId ?? null)) {
          throw new Error('Storage V2 generation changed during Ledger provisioning')
        }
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
        if (status !== 'committed') throw new Error(`Ledger provisioning commit failed: ${status}`)
      }
      const next = nextJournal(journal, 'committed-pending-cleanup', this.now())
      assertAdvanced(
        await this.options.credentialRepository.advanceJournal(next, journal.revision),
        'Ledger commit finalization'
      )
      journal = next
    }
    if (journal.phase === 'committed-pending-cleanup') {
      for (const transition of journal.transitions) {
        if (transition.kind !== 'replace') continue
        const sourceSet = await this.options.credentialRepository.getCredentialSetByGeneration(
          transition.sourceCredentialGenerationId
        )
        const pointer = await this.options.storageRepository.getActivePointer()
        if (
          !sourceSet ||
          sourceSet.credentialSetRef !== existing?.credentialRef ||
          sourceSet.manifest.keyDomainId !== keyDomainId ||
          sourceSet.manifest.credentialGenerationId !== transition.sourceCredentialGenerationId ||
          journal.transactionId !== transactionId ||
          journal.operation !== 'migrate' ||
          journal.transitions.length !== 1 ||
          journal.targetMetadataGenerationId !== generationId ||
          transition.keyDomainId !== keyDomainId ||
          transition.targetCredentialGenerationId !== identity.credentialGenerationId ||
          transition.targetCredentialSetRef !== identity.credentialSetRef ||
          pointer?.generationId !== generationId ||
          pointer.sourceFingerprint !== sourceFingerprint ||
          !target.keyDomains.some(
            domain =>
              domain.id === keyDomainId && domain.credentialRef === identity.credentialSetRef
          )
        ) {
          throw new Error('Ledger credential replacement could not be confirmed')
        }
        const retirement = await this.options.credentialRepository.retire({
          schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
          credentialSetRef: sourceSet.credentialSetRef,
          credentialGenerationId: sourceSet.manifest.credentialGenerationId,
          keyDomainId: sourceSet.manifest.keyDomainId,
          reason: 'superseded',
          replacementCredentialSetRef: transition.targetCredentialSetRef,
          transactionId: journal.transactionId,
          retiredAt: Math.max(journal.updatedAt, this.now())
        })
        if (retirement !== 'created' && retirement !== 'already-exists') {
          throw new Error(`Ledger credential retirement failed: ${retirement}`)
        }
        const purged = await this.options.credentialRepository.purgeRetiredEnvelopes(
          sourceSet.credentialSetRef,
          journal.transactionId
        )
        if (purged !== 'purged' && purged !== 'already-purged') {
          throw new Error(`Ledger credential cleanup failed: ${purged}`)
        }
      }
      const next = nextJournal(journal, 'complete', this.now())
      assertAdvanced(
        await this.options.credentialRepository.advanceJournal(next, journal.revision),
        'Ledger cleanup'
      )
    }
    return this.result('committed', target, keyDomainId, transactionId)
  }

  private async verifyCredential(
    identity: CredentialIdentity,
    expected: LedgerMultichainHardwareCredential,
    password: string,
    transactionId: ReturnType<typeof parseCredentialTransactionId>
  ): Promise<void> {
    const set = await this.options.credentialRepository.getCredentialSet(identity.credentialSetRef)
    if (
      !set ||
      set.transactionId !== transactionId ||
      set.manifest.keyDomainId !== identity.keyDomainId ||
      set.manifest.source !== 'hardware' ||
      !hardwareCredentialMetadataEquals(set.manifest.hardware, metadata(expected)) ||
      set.manifest.credentialGenerationId !== identity.credentialGenerationId ||
      set.manifest.engines.multichain?.credentialRef !== identity.engineCredentialRef
    ) {
      throw new Error('Staged Ledger CredentialSet does not match')
    }
    const envelope = await this.options.credentialRepository.getEnvelope(
      identity.engineCredentialRef
    )
    if (
      !envelope ||
      envelope.transactionId !== transactionId ||
      envelope.aad.engine !== 'multichain' ||
      envelope.aad.keyDomainId !== identity.keyDomainId ||
      envelope.aad.credentialGenerationId !== identity.credentialGenerationId ||
      envelope.aad.credentialRef !== identity.engineCredentialRef
    ) {
      throw new Error('Staged Ledger credential envelope is missing')
    }
    const legacy = decodeV1EncryptedCredentialEnvelope(
      await unwrapHardwareCredentialEnvelope(envelope, password)
    )
    const actual = await readHardwareCredentialEnvelope(legacy, password)
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error('Staged Ledger credential payload changed')
    }
  }

  private async snapshotAfterNamedNearRepair(
    snapshot: StorageV2Snapshot,
    password: string
  ): Promise<StorageV2Snapshot> {
    const repaired = await repairLedgerNamedNearImplicitAddresses({
      storageRepository: this.options.storageRepository,
      credentialRepository: this.options.credentialRepository,
      password,
      now: this.now
    })
    if (!repaired.repaired || repaired.generationId === snapshot.manifest.generationId) {
      return snapshot
    }
    const next = repaired.generationId
      ? await this.options.storageRepository.getSnapshot(
          parseStorageV2GenerationId(repaired.generationId)
        )
      : null
    if (!next) throw new Error('Repaired Ledger Storage V2 generation is missing')
    return next
  }

  private result(
    status: LedgerHardwareProvisioningResult['status'],
    snapshot: StorageV2Snapshot,
    keyDomainId: string,
    transactionId: ReturnType<typeof parseCredentialTransactionId>
  ): LedgerHardwareProvisioningResult {
    const accountIds = snapshot.accounts
      .filter(account => account.keyDomainId === keyDomainId)
      .map(account => account.id)
    return {
      status,
      generationId: snapshot.manifest.generationId,
      transactionId,
      keyDomainId,
      accountIds
    }
  }
}
