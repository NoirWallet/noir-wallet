import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { CredentialPasswordChangeCoordinator } from '@/infrastructure/keyring/migration/credential-password-change-coordinator'
import { SoftwareWalletProvisioningCoordinator } from '@/infrastructure/keyring/software-wallet-provisioning-coordinator'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { SecureStorage, type CredentialInspection } from '@/core/wallet/secure-storage'
import { legacyZcashHardwareWalletData } from '@/core/wallet/hardware-wallet-data'
import { assertNewPassword } from '@/core/wallet/password-policy'
import type { Network, WalletItem } from '@/types'
import { indexedDbNearAttachedKeySlotStore } from '@/infrastructure/keyring/near-attached-keys'
import { rewrapPrivateKeyVault } from '@/infrastructure/keyring/private-key-vault-rewrap'
import {
  CREDENTIAL_REPOSITORY_DATABASE,
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import {
  hasPersistedRecords,
  STORAGE_V2_DATABASE
} from '@/infrastructure/persistence/repositories/indexed-db-storage-v2-database'
import type { StorageV2Snapshot } from '@/ports/repositories'
import { parseAccountId } from '@/core/accounts/domain'
import { keySourceSupportsChainFamily, resolveKeyDomain } from '@/core/accounts/application'
import { parseKeyDomainId, type CredentialSetManifest } from '@/core/keyring/domain'
import { ActiveAccountSelectionCoordinator } from '@/infrastructure/keyring/active-account-selection-coordinator'
import {
  KeystoneHardwareProvisioningCoordinator,
  type KeystoneHardwareProvisioningInput,
  type KeystoneHardwareProvisioningResult
} from '@/infrastructure/keyring/keystone-hardware-provisioning-coordinator'
import {
  LedgerHardwareProvisioningCoordinator,
  type LedgerHardwareProvisioningInput,
  type LedgerHardwareProvisioningResult
} from '@/infrastructure/keyring/ledger-hardware-provisioning-coordinator'
import {
  isNativeHardwareWalletId,
  isNativeV2CredentialKeyDomain
} from '@/core/wallet/native-hardware-identity'
import type { ActiveWalletSetMode } from '@/core/wallet/wallet-unlock-path'
import {
  PrivateKeyProvisioningCoordinator,
  type PrivateKeyPreviewInput,
  type PrivateKeyPreviewResult,
  type PrivateKeyProvisioningInput,
  type PrivateKeyProvisioningResult
} from '@/infrastructure/keyring/private-key-provisioning-coordinator'
import { decodeV1EncryptedCredentialEnvelope } from '@/infrastructure/keyring/migration/v1-credential-envelope'
import { parseRawEncryptedVault } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import type { CredentialSessionUnlockCredential } from '@/infrastructure/keyring/session'
import {
  CredentialAuthenticationError,
  credentialEnvelopePairFormat,
  unwrapPrivateKeyCredentialEnvelope,
  unwrapSoftwareCredentialEnvelopePair,
  unwrapZcashCredentialEnvelope
} from '@/infrastructure/keyring/credential-envelope-authentication'
import {
  readActiveHardwareCredential,
  verifyActiveHardwareCredentialInventory
} from '@/infrastructure/keyring/active-hardware-credential-inventory'
import type { EncryptedCredentialEnvelopeRecord } from '@/ports/repositories'
import { getEvmNetworkConfig, getNearNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  getBitcoinChainId,
  getZcashChainId,
  parseChainId,
  type ChainDefinition
} from '@/core/chains/registry'
import { OffscreenCompatibilityWorkerPort } from './offscreen-compatibility-worker'
import { EvmNetworkMetadataCoordinator } from '@/infrastructure/keyring/evm-network-metadata-coordinator'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  resolveEvmNetworkCatalog,
  resolvePersistedEvmNetworkChainIds
} from '@/core/chains/evm-runtime-config'
import {
  SETTINGS_STORAGE_KEY,
  resolvePersistedNetworkChainEndpointSettings
} from '@/lib/wallet-settings-storage'
import { NetworkAccountMetadataCoordinator } from '@/infrastructure/keyring/network-account-metadata-coordinator'
import type {
  NearIdentityChange,
  NetworkAccountMetadataInput
} from '@/infrastructure/keyring/network-account-metadata-coordinator'
import {
  createExtensionNearIdentityPinStore,
  createNearIdentityPin
} from './near/near-identity-pin'
import { createNearAccessKeyStore, readNearAccessKeyScope } from '@/core/chains/near/access-keys'
import {
  nearPrivateKeyExportField,
  type NearPrivateKeyType
} from '@/core/keyring/application/private-key-near-import'
import {
  createConfiguredNearRpcClient,
  discoverNearAccountCandidates
} from '@/infrastructure/chains/near'
import type { KeyringCommandBinding, KeyringCommandPayload } from '@/core/keyring/ports'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { parseRawExportedPrivateKey } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import {
  isStoredAccountNetworkEnabled,
  reconcileReimportedWallets,
  withMetadataLock,
  WALLET_STATE_KEY,
  parseWalletSnapshot
} from '@/lib/wallet-metadata-storage'
import { ChromeConfidentialFundingStore } from './confidential-funding-store'

export function getProvisioningChainProfile() {
  return Object.freeze({
    zcashNetwork: DEFAULT_NETWORK,
    zcashChainId: getZcashChainId(DEFAULT_NETWORK),
    evmChainId: getEvmNetworkConfig(DEFAULT_NETWORK).chainId,
    bitcoinChainId: getBitcoinChainId(DEFAULT_NETWORK)
  })
}

interface ActiveMultichainCredentialRecord {
  readonly keyDomainId: string
  readonly manifest: Extract<CredentialSetManifest, { readonly source: 'software' | 'private-key' }>
  readonly zcashEnvelope?: EncryptedCredentialEnvelopeRecord
  readonly multichainEnvelope: EncryptedCredentialEnvelopeRecord
}

export interface ActiveCredentialSessionInventory {
  readonly softwareCredentials: readonly CredentialSessionUnlockCredential[]
  readonly hardwareCredentialCount: number
}

export interface ActiveCredentialSessionDescriptorInventory {
  readonly softwareCredentials: readonly Readonly<{
    keyDomainId: string
    credentialGenerationId: string
  }>[]
  readonly hardwareCredentialCount: number
}

export interface ExportWalletPrivateKeyInput {
  readonly keyDomainId: string
  readonly accountId: string
  readonly chainId: string
  readonly password: string
  readonly binding: Extract<KeyringCommandBinding, { readonly kind: 'credential' }>
  readonly bitcoinAddressType?: 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' | 'p2tr'
  readonly nearScheme?: 'ed25519' | 'ml-dsa-65'
}

export interface ExportTaskKeysInput {
  readonly keyDomainId: string
  readonly accountId: string
  readonly password: string
  readonly binding: Extract<KeyringCommandBinding, { readonly kind: 'credential' }>
  readonly network: 'mainnet' | 'testnet'
  readonly taskSequence: number
  // The task's BSC legs, each with the address the wallet recorded for it.
  readonly accounts: readonly Readonly<{ appId: string; address: string }>[]
  // Encrypts the key file; null leaves the keys in it readable.
  readonly filePassword: string | null
}

function parseTaskKeyFile(value: unknown): string {
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.keys(value).length !== 1 ||
    typeof (value as { file?: unknown }).file !== 'string'
  ) {
    throw new Error('Task key export result is invalid')
  }
  return (value as { file: string }).file
}

function chainIdForAddressScheme(
  snapshot: StorageV2Snapshot,
  matches: (scheme: string) => boolean,
  label: string,
  preferredChainId?: string
): string {
  const chainIds = new Set<string>(
    snapshot.addresses
      .filter(address => matches(address.scheme))
      .map(
        address =>
          snapshot.chainAccounts.find(account => account.id === address.chainAccountId)?.scope
            .chainId
      )
      .filter((chainId): chainId is NonNullable<typeof chainId> => chainId !== undefined)
  )
  if (preferredChainId !== undefined && chainIds.has(preferredChainId)) return preferredChainId
  if (chainIds.size !== 1) throw new Error(`Storage V2 ${label} chain profile is ambiguous`)
  return [...chainIds][0]
}

export function resolveChainProfile(snapshot: StorageV2Snapshot) {
  const provisioning = getProvisioningChainProfile()
  const hasSoftwareWallet = snapshot.keyDomains.some(
    keyDomain => keyDomain.source.kind === 'software'
  )
  const resolve = (
    matches: (scheme: string) => boolean,
    label: string,
    fallback: string,
    preferredChainId?: string
  ): string => {
    try {
      return chainIdForAddressScheme(snapshot, matches, label, preferredChainId)
    } catch (error) {
      if (hasSoftwareWallet) throw error
      return fallback
    }
  }
  return Object.freeze({
    zcashNetwork: DEFAULT_NETWORK,
    zcashChainId: resolve(
      scheme => scheme.startsWith('zcash-'),
      'Zcash',
      provisioning.zcashChainId,
      provisioning.zcashChainId
    ),
    evmChainId: resolve(
      scheme => scheme === 'evm',
      'EVM',
      provisioning.evmChainId,
      provisioning.evmChainId
    ),
    bitcoinChainId: resolve(
      scheme => scheme.startsWith('bitcoin-'),
      'Bitcoin',
      provisioning.bitcoinChainId,
      provisioning.bitcoinChainId
    )
  })
}

async function primaryNearAccessKeyScheme(
  walletId: string,
  accountId: string,
  chainId: string
): Promise<NearPrivateKeyType | null> {
  if (chainId !== 'near:mainnet' && chainId !== 'near:testnet') return null
  const scope = await readNearAccessKeyScope(walletId, accountId, chainId)
  if (scope.primaryPublicKey === null) return null
  const primary = scope.records.find(record => record.publicKey === scope.primaryPublicKey)
  if (!primary) throw new Error('NEAR access key primary does not match a record')
  return primary.scheme
}

export interface WalletUpgrade {
  prepare(): Promise<void>
  unlock<Result extends { success: boolean }>(
    password: string,
    unlock: () => Promise<Result>
  ): Promise<Result | { success: false; needsHardwareReconnect: true }>
  blocksSetup(local: Readonly<Record<string, unknown>>): boolean
  hasCredentials(walletId: string): Promise<boolean>
  removeWallet(walletId: string): Promise<void>
  reset(): Promise<void>
}

export class CredentialLifecycleCoordinator {
  upgrade?: WalletUpgrade
  private readonly credentialRepository = new IndexedDbCredentialRepository()
  private readonly storageRepository = new IndexedDbStorageV2Repository()
  private readonly nearIdentityPins = createExtensionNearIdentityPinStore()
  private readonly nearAccessKeys = createNearAccessKeyStore({
    async get(keys) {
      const stored = await chrome.storage.local.get([...keys])
      const result: Record<string, unknown> = {}
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key]
      }
      return result
    },
    async set(values) {
      await chrome.storage.local.set({ ...values })
    }
  })
  private readonly networkAccountMetadata = new NetworkAccountMetadataCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository,
    readNearIdentityPin: scope => this.nearIdentityPins.read({ network: 'mainnet', ...scope }),
    onNearIdentityChanged: change => this.publishNearIdentityChange(change)
  })
  private readonly compatibilityWorker = new OffscreenCompatibilityWorkerPort()
  private readonly softwareProvisioning = new SoftwareWalletProvisioningCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository,
    compatibilityWorker: this.compatibilityWorker
  })
  private readonly passwordChange = new CredentialPasswordChangeCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository,
    compatibilityWorker: this.compatibilityWorker,
    nearAttachedKeys: {
      store: indexedDbNearAttachedKeySlotStore,
      rewrapVault: (vault, currentPassword, newPassword) =>
        rewrapPrivateKeyVault({
          vault,
          currentPassword,
          newPassword,
          scope: { chainFamily: 'near' }
        })
    }
  })
  private readonly activeAccountSelection = new ActiveAccountSelectionCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository
  })
  private readonly evmNetworkMetadata = new EvmNetworkMetadataCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository
  })
  private readonly hardwareProvisioning = new KeystoneHardwareProvisioningCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository
  })
  private readonly ledgerProvisioning = new LedgerHardwareProvisioningCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository
  })
  private readonly privateKeyProvisioning = new PrivateKeyProvisioningCoordinator({
    credentialRepository: this.credentialRepository,
    storageRepository: this.storageRepository,
    readNearIdentityPin: scope => this.nearIdentityPins.read({ network: 'mainnet', ...scope }),
    listNearIdentityPins: async () => {
      const pins = await this.nearIdentityPins.list()
      return pins.map(pin => ({
        walletId: pin.walletId,
        accountId: pin.accountId,
        address: pin.address
      }))
    },
    onNearIdentityChanged: change => this.publishNearIdentityChange(change),
    discoverNearAccountCandidates: input => {
      const config = getNearNetworkConfig(input.network)
      return discoverNearAccountCandidates({
        network: input.network,
        publicKeys: input.publicKeys,
        flow: 'private-key',
        importedAccountIds: input.importedAccountIds,
        rpc: createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
      })
    },
    writeNearIdentityPin: input => this.nearIdentityPins.write(createNearIdentityPin(input)),
    nearAccessKeys: this.nearAccessKeys
  })
  private synchronizationQueue: Promise<void> = Promise.resolve()

  private async softwareEnvelope(walletId: string, password: string) {
    const { softwareRecords } = await this.loadActiveCredentialState(walletId)
    const record = softwareRecords[0]
    if (!record?.zcashEnvelope) return null
    return decodeV1EncryptedCredentialEnvelope(
      await unwrapZcashCredentialEnvelope(record.zcashEnvelope, password)
    )
  }

  async readHardwareWalletData(walletId: string, password: string) {
    const snapshot = await readActiveStorageV2Snapshot(this.storageRepository)
    if (!snapshot) return null
    const credential = await readActiveHardwareCredential(
      this.credentialRepository,
      snapshot,
      parseKeyDomainId(walletId),
      password
    )
    return legacyZcashHardwareWalletData(credential)
  }

  async inspectWalletCredential(
    walletId: string,
    hardware: boolean,
    password: string
  ): Promise<CredentialInspection> {
    try {
      if (!hardware) {
        const envelope = await this.softwareEnvelope(walletId, password)
        return envelope ? SecureStorage.inspectEnvelope(envelope, password) : { status: 'missing' }
      }
      const snapshot = await readActiveStorageV2Snapshot(this.storageRepository)
      if (!snapshot?.keyDomains.some(domain => domain.id === walletId)) return { status: 'missing' }
      const data = await readActiveHardwareCredential(
        this.credentialRepository,
        snapshot,
        parseKeyDomainId(walletId),
        password
      )
      return { status: 'valid', data }
    } catch (error) {
      if (error instanceof CredentialAuthenticationError) return { status: 'wrong_password' }
      throw error
    }
  }

  async loadWalletSeedPhrase(walletId: string, password: string): Promise<string | null> {
    const result = await this.inspectWalletCredential(walletId, false, password)
    if (result.status !== 'valid') return null
    const data = result.data
    return data &&
      typeof data === 'object' &&
      'seedPhrase' in data &&
      typeof data.seedPhrase === 'string'
      ? data.seedPhrase
      : null
  }

  provisionSoftware(wallet: WalletItem, password: string, seedPhrase?: string) {
    const operation = this.synchronizationQueue.then(async () => {
      const envelope =
        seedPhrase === undefined
          ? await this.softwareEnvelope(wallet.id, password)
          : await SecureStorage.encrypt(JSON.stringify({ seedPhrase }), password)
      if (!envelope) throw new Error('Active software credential is missing')
      await this.softwareProvisioning.provision({
        wallet,
        envelope,
        password,
        chains: getProvisioningChainProfile()
      })
      await this.evmNetworkMetadata.synchronize(await this.readPersistedEvmNetworkChainIds())
    })
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  async prepareUnlock(password: string) {
    const snapshot = await readActiveStorageV2Snapshot(this.storageRepository)
    if (!snapshot) throw new Error('Storage V2 is not active')
    await this.passwordChange.recoverPasswordChange({
      password,
      chains: resolveChainProfile(snapshot)
    })
    const upgraded = await this.upgradeLegacyCredentialAuthentication(password)
    return upgraded ? 'synchronized' : 'already-synchronized'
  }

  synchronizeEvmNetworkMetadata(settings?: ChainEndpointSettings) {
    const operation = this.synchronizationQueue
      .catch(() => {})
      .then(async () =>
        this.evmNetworkMetadata.synchronize(
          settings
            ? resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings).map(network => network.chainId)
            : await this.readPersistedEvmNetworkChainIds()
        )
      )
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  async readNearChainIdsByAccount(): Promise<ReadonlyMap<string, readonly string[]>> {
    const pointer = await this.storageRepository.getActivePointer()
    if (!pointer) return new Map()
    const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
    if (!snapshot) return new Map()
    const chains = new Map<string, string[]>()
    for (const chainAccount of snapshot.chainAccounts) {
      if (!chainAccount.scope.chainId.startsWith('near:')) continue
      const key = `${chainAccount.scope.keyDomainId}:${chainAccount.scope.accountId}`
      const current = chains.get(key)
      if (current) current.push(chainAccount.scope.chainId)
      else chains.set(key, [chainAccount.scope.chainId])
    }
    return chains
  }

  synchronizeNetworkAccountMetadata(values: readonly NetworkAccountMetadataInput[]) {
    const operation = this.synchronizationQueue
      .catch(() => {})
      .then(() => this.networkAccountMetadata.synchronize(values))
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  selectActiveAccount(keyDomainId: string, accountId: string) {
    const operation = this.synchronizationQueue.then(() =>
      this.activeAccountSelection.select({
        keyDomainId: parseKeyDomainId(keyDomainId),
        accountId: parseAccountId(accountId)
      })
    )
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  async assertActiveAccountSupportsChain(
    keyDomainId: string,
    accountId: string,
    family: ChainDefinition['family']
  ): Promise<void> {
    const pointer = await this.storageRepository.getActivePointer()
    if (!pointer) throw new Error('Active Wallet storage is unavailable')
    const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
    if (
      !snapshot ||
      snapshot.manifest.status !== 'verified' ||
      snapshot.manifest.generationId !== pointer.generationId ||
      snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint
    ) {
      throw new Error('Active Wallet storage does not match its pointer')
    }
    const active = snapshot.manifest.activeAccount
    if (active?.keyDomainId !== keyDomainId || active.accountId !== accountId) {
      throw new Error('Active account changed. Review this action again.')
    }
    const keyDomain = resolveKeyDomain(snapshot.keyDomains, active.keyDomainId)
    if (!keySourceSupportsChainFamily(keyDomain.source, family)) {
      throw new Error(`The active Wallet does not support ${family}`)
    }
    if (keyDomain.source.kind === 'software') {
      if (!(await isStoredAccountNetworkEnabled(keyDomainId, accountId, DEFAULT_NETWORK, family))) {
        throw new Error(`The active Wallet has not enabled ${family}`)
      }
    }
  }

  async activeAccountSupportsChain(family: ChainDefinition['family']): Promise<boolean | null> {
    const pointer = await this.storageRepository.getActivePointer()
    if (!pointer) return null
    const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
    if (
      !snapshot ||
      snapshot.manifest.status !== 'verified' ||
      snapshot.manifest.generationId !== pointer.generationId ||
      snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint
    ) {
      throw new Error('Active Wallet storage does not match its pointer')
    }
    const active = snapshot.manifest.activeAccount
    if (!active) throw new Error('Active Wallet has no selected Account')
    const keyDomain = resolveKeyDomain(snapshot.keyDomains, active.keyDomainId)
    if (!keySourceSupportsChainFamily(keyDomain.source, family)) return false
    if (keyDomain.source.kind !== 'software') return true
    return isStoredAccountNetworkEnabled(
      active.keyDomainId,
      active.accountId,
      DEFAULT_NETWORK,
      family
    )
  }

  provisionKeystoneHardware(
    input: KeystoneHardwareProvisioningInput
  ): Promise<KeystoneHardwareProvisioningResult> {
    const operation = this.synchronizationQueue.then(async () => {
      const result = await this.hardwareProvisioning.provision({
        ...input,
        evmChainIds: await this.readPersistedEvmNetworkChainIds()
      })
      await this.reconcileWalletDeletions(result.keyDomainId)
      return result
    })
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  private publishNearIdentityChange(change: NearIdentityChange): Promise<void> {
    return import('./near/near-identity-change').then(({ publishNearIdentityChange }) =>
      publishNearIdentityChange(change)
    )
  }

  reconcileImportedNearAccounts(network: Network) {
    const operation = this.synchronizationQueue
      .catch(() => {})
      .then(() => this.privateKeyProvisioning.reconcileImplicitNearAccounts(network))
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  provisionPrivateKey(input: PrivateKeyProvisioningInput): Promise<PrivateKeyProvisioningResult> {
    const operation = this.synchronizationQueue.then(async () => {
      const result = await this.privateKeyProvisioning.provision({
        ...input,
        evmChainIds: await this.readPersistedEvmNetworkChainIds()
      })
      await this.reconcileWalletDeletions(result.keyDomainId)
      return result
    })
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  provisionLedgerHardware(
    input: LedgerHardwareProvisioningInput
  ): Promise<LedgerHardwareProvisioningResult> {
    const operation = this.synchronizationQueue.then(async () => {
      const result = await this.ledgerProvisioning.provision({
        ...input,
        evmChainIds: await this.readPersistedEvmNetworkChainIds()
      })
      await this.reconcileWalletDeletions(result.keyDomainId)
      return result
    })
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  reconcileWalletDeletions(targetWalletId?: string): Promise<void> {
    return reconcileReimportedWallets(async (deleted, pending) => {
      if (
        targetWalletId !== undefined &&
        !deleted.has(targetWalletId) &&
        !pending.has(targetWalletId)
      )
        return []
      const pointer = await this.storageRepository.getActivePointer()
      if (!pointer) return []
      const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
      if (
        !snapshot ||
        snapshot.manifest.status !== 'verified' ||
        snapshot.manifest.generationId !== pointer.generationId ||
        snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint
      ) {
        return []
      }
      const verified: string[] = []
      const removal = pending.size
        ? await this.credentialRepository.findIncompleteJournal('remove')
        : null
      for (const domain of snapshot.keyDomains) {
        if (targetWalletId !== undefined && domain.id !== targetWalletId) continue
        const task = pending.get(domain.id)
        if (!task && !deleted.has(domain.id)) continue
        const accounts = snapshot.accounts.filter(account => account.keyDomainId === domain.id)
        if (!accounts.length || (task && removal)) continue
        if (!isNativeV2CredentialKeyDomain(domain)) {
          const wallet = task?.wallet
          if (
            !wallet ||
            wallet.accounts.length !== accounts.length ||
            !accounts.every(account =>
              wallet.accounts.some(
                item => item.id === account.id && item.derivationIndex === account.accountIndex
              )
            )
          )
            continue
        }
        const credential = await this.credentialRepository.validateForActivation(
          domain.credentialRef,
          domain.id
        )
        if (
          credential.status === 'active' &&
          credential.record &&
          credential.record.manifest.credentialGenerationId !== task?.credentialGenerationId
        )
          verified.push(domain.id)
      }
      const completed = verified.filter(id => deleted.has(id))
      if (completed.length > 0) {
        await new ChromeConfidentialFundingStore().deletePreparedPlansForWallets(new Set(completed))
      }
      return verified
    })
  }

  previewPrivateKey(input: PrivateKeyPreviewInput): Promise<PrivateKeyPreviewResult> {
    const operation = this.synchronizationQueue.then(async () =>
      this.privateKeyProvisioning.preview({
        ...input,
        evmChainIds: await this.readCurrentEvmNetworkChainIds()
      })
    )
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  async assertWalletSetupAvailable(): Promise<void> {
    await withMetadataLock(async () => {
      const local = await chrome.storage.local.get(null)
      if (
        (WALLET_STATE_KEY in local &&
          parseWalletSnapshot(local[WALLET_STATE_KEY])?.state.wallets.length !== 0) ||
        this.upgrade?.blocksSetup(local) ||
        [
          local.wallet_deleted_records,
          local.wallet_pending_account_cleanup,
          local.wallet_cleanup_pending_ids
        ].some(records => records != null && Object.keys(records).length > 0) ||
        (await hasPersistedRecords(STORAGE_V2_DATABASE.name)) ||
        (await hasPersistedRecords(CREDENTIAL_REPOSITORY_DATABASE.name))
      ) {
        throw new Error('Wallet setup is unavailable while existing wallet data is present')
      }
    })
  }

  async hasActiveWalletSet(): Promise<boolean> {
    return (await this.getActiveWalletSetMode()) !== 'inactive'
  }

  async getActiveWalletSetMode(): Promise<ActiveWalletSetMode> {
    const pointer = await this.storageRepository.getActivePointer()
    if (!pointer) return 'inactive'
    const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
    if (!snapshot) throw new Error('Active Storage V2 generation is missing')
    if (snapshot.keyDomains.length === 0) return 'inactive'
    if (
      snapshot.keyDomains.every(
        keyDomain => keyDomain.source.kind === 'hardware' && isNativeHardwareWalletId(keyDomain.id)
      )
    ) {
      return 'native-v2-hardware-only'
    }
    if (
      snapshot.keyDomains.every(
        keyDomain =>
          keyDomain.source.kind === 'private-key' &&
          keyDomain.id.startsWith('wallet:private-key-v2:')
      )
    ) {
      return 'native-v2-private-key-only'
    }
    if (
      snapshot.keyDomains.every(
        keyDomain =>
          (keyDomain.source.kind === 'hardware' && isNativeHardwareWalletId(keyDomain.id)) ||
          (keyDomain.source.kind === 'private-key' &&
            keyDomain.id.startsWith('wallet:private-key-v2:'))
      )
    ) {
      return 'native-v2-mixed'
    }
    return 'software-or-zcash'
  }

  changePassword(currentPassword: string, newPassword: string) {
    const operation = this.synchronizationQueue.then(async () => {
      assertNewPassword(newPassword)
      const snapshot = await readActiveStorageV2Snapshot(this.storageRepository)
      if (!snapshot) throw new Error('Storage V2 is not active')
      await this.passwordChange.changePassword({
        currentPassword,
        newPassword,
        chains: resolveChainProfile(snapshot)
      })
    })
    this.synchronizationQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  async passwordChangeFailureRequiresLock(): Promise<boolean> {
    const journal = await this.credentialRepository.findIncompleteJournal('change-password')
    return journal?.phase === 'committing' || journal?.phase === 'committed-pending-cleanup'
  }

  async getActiveSoftwareCredentialDescriptorInventory(): Promise<
    readonly Readonly<{ keyDomainId: string; credentialGenerationId: string }>[]
  > {
    const records = await this.loadActiveSoftwareCredentialRecords()
    return Object.freeze(
      records.map(record =>
        Object.freeze({
          keyDomainId: record.keyDomainId,
          credentialGenerationId: record.manifest.credentialGenerationId
        })
      )
    )
  }

  async getActiveCredentialSessionDescriptorInventory(): Promise<ActiveCredentialSessionDescriptorInventory> {
    const { snapshot, softwareRecords } = await this.loadActiveCredentialState()
    return Object.freeze({
      softwareCredentials: Object.freeze(
        softwareRecords.map(record =>
          Object.freeze({
            keyDomainId: record.keyDomainId,
            credentialGenerationId: record.manifest.credentialGenerationId
          })
        )
      ),
      hardwareCredentialCount:
        snapshot?.keyDomains.filter(keyDomain => keyDomain.source.kind === 'hardware').length ?? 0
    })
  }

  async getActiveCredentialSessionInventory(
    password: string
  ): Promise<ActiveCredentialSessionInventory> {
    const { snapshot, softwareRecords } = await this.loadActiveCredentialState()
    const inventory = await this.readSoftwareCredentialInventory(softwareRecords, password)
    const softwareCredentials = inventory.map(credential => {
      if (!credential.zcashEnvelope || !snapshot) return credential
      const accountIndexes = snapshot.accounts
        .filter(account => account.keyDomainId === credential.keyDomainId)
        .map(account => account.accountIndex)
      return { ...credential, zcashAccounts: { network: DEFAULT_NETWORK, accountIndexes } }
    })
    const hardwareCredentialCount = snapshot
      ? await verifyActiveHardwareCredentialInventory(this.credentialRepository, snapshot, password)
      : 0
    return Object.freeze({
      softwareCredentials: Object.freeze(softwareCredentials),
      hardwareCredentialCount
    })
  }

  async getActiveSoftwareCredentialInventory(
    password: string
  ): Promise<readonly CredentialSessionUnlockCredential[]> {
    const records = await this.loadActiveSoftwareCredentialRecords()
    return this.readSoftwareCredentialInventory(records, password)
  }

  async exportPrivateKey(input: ExportWalletPrivateKeyInput) {
    const { snapshot, softwareRecords } = await this.loadActiveCredentialState()
    if (!snapshot) throw new Error('Storage V2 is not active')
    const keyDomainId = parseKeyDomainId(input.keyDomainId)
    const accountId = parseAccountId(input.accountId)
    const chainId = parseChainId(input.chainId).id
    const keyDomain = snapshot.keyDomains.find(item => item.id === keyDomainId)
    const account = snapshot.accounts.find(
      item => item.id === accountId && item.keyDomainId === keyDomainId
    )
    const chainAccount = snapshot.chainAccounts.find(
      item =>
        item.scope.keyDomainId === keyDomainId &&
        item.scope.accountId === accountId &&
        item.scope.chainId === chainId
    )
    if (!keyDomain || keyDomain.source.kind === 'hardware' || !account || !chainAccount) {
      throw new Error('Private-key export is unavailable for this Account')
    }
    if (
      String(input.binding.keyDomainId) !== keyDomainId ||
      !softwareRecords.some(
        record =>
          record.keyDomainId === keyDomainId &&
          record.manifest.credentialGenerationId === String(input.binding.credentialGenerationId)
      )
    ) {
      throw new Error('Private-key export credential binding mismatch')
    }
    const record = softwareRecords.find(item => item.keyDomainId === keyDomainId)
    if (!record) throw new Error('Private-key export credential is missing')
    if (record.manifest.source === 'private-key') {
      const scope = record.manifest.privateKey
      if (
        (scope.chainFamily === 'eip155' && !chainId.startsWith('eip155:')) ||
        (scope.chainFamily === 'bip122' && chainId !== getBitcoinChainId(scope.bitcoinNetwork)) ||
        (scope.chainFamily === 'solana' && !chainId.startsWith('solana:')) ||
        (scope.chainFamily === 'near' && !chainId.startsWith('near:'))
      ) {
        throw new Error('Private-key export chain is outside the credential scope')
      }
    }
    const nearScheme =
      input.nearScheme === 'ed25519' || input.nearScheme === 'ml-dsa-65'
        ? input.nearScheme
        : await primaryNearAccessKeyScheme(keyDomainId, accountId, chainId)
    const nearExportField = chainId.startsWith('near:')
      ? nearPrivateKeyExportField(keyDomain.source, nearScheme)
      : {}
    const { payload, vault: parsedVault } = await this.unwrapExportVault(record, input.password)
    try {
      const commandPayload: KeyringCommandPayload = chainId.startsWith('eip155:')
        ? {
            vault: parsedVault,
            password: input.password,
            chainId,
            addressIndex: account.accountIndex
          }
        : chainId.startsWith('bip122:')
          ? {
              vault: parsedVault,
              password: input.password,
              chainId,
              addressType:
                input.bitcoinAddressType === 'p2sh-p2wpkh'
                  ? 'p2sh_p2wpkh'
                  : (input.bitcoinAddressType ?? 'p2wpkh'),
              accountIndex: account.accountIndex,
              change: false,
              addressIndex: 0
            }
          : chainId.startsWith('solana:') || chainId.startsWith('near:')
            ? {
                vault: parsedVault,
                password: input.password,
                chainId,
                accountIndex: account.accountIndex,
                addressIndex: 0,
                ...nearExportField
              }
            : (() => {
                throw new Error('Private-key export does not support this chain')
              })()
      return await this.executeExportCommand(
        {
          operation: 'credential.export-private-key',
          binding: input.binding,
          payload: commandPayload
        },
        parseRawExportedPrivateKey
      )
    } finally {
      payload.fill(0)
    }
  }

  /**
   * The key file of a task's BSC legs, after the Worker checks the password as for a private-key
   * export and each leg's address against the engine.
   */
  async exportTaskKeys(input: ExportTaskKeysInput): Promise<string> {
    const { snapshot, softwareRecords } = await this.loadActiveCredentialState()
    if (!snapshot) throw new Error('Storage V2 is not active')
    const keyDomainId = parseKeyDomainId(input.keyDomainId)
    const accountId = parseAccountId(input.accountId)
    const keyDomain = snapshot.keyDomains.find(item => item.id === keyDomainId)
    const account = snapshot.accounts.find(
      item => item.id === accountId && item.keyDomainId === keyDomainId
    )
    if (!keyDomain || keyDomain.source.kind === 'hardware' || !account) {
      throw new Error('Task key export is unavailable for this Account')
    }
    if (
      String(input.binding.keyDomainId) !== keyDomainId ||
      !softwareRecords.some(
        record =>
          record.keyDomainId === keyDomainId &&
          record.manifest.credentialGenerationId === String(input.binding.credentialGenerationId)
      )
    ) {
      throw new Error('Task key export credential binding mismatch')
    }
    const record = softwareRecords.find(item => item.keyDomainId === keyDomainId)
    if (!record) throw new Error('Task key export credential is missing')
    if (
      record.manifest.source === 'private-key' &&
      record.manifest.privateKey.chainFamily !== 'eip155'
    ) {
      throw new Error('Task key export chain is outside the credential scope')
    }
    const { payload, vault } = await this.unwrapExportVault(record, input.password)
    try {
      return await this.executeExportCommand(
        {
          operation: 'credential.export-task-keys',
          binding: input.binding,
          payload: {
            vault,
            password: input.password,
            addressIndex: account.accountIndex,
            network: input.network,
            taskSequence: input.taskSequence,
            accounts: input.accounts.map(item => ({ appId: item.appId, address: item.address })),
            filePassword: input.filePassword
          }
        },
        parseTaskKeyFile
      )
    } finally {
      payload.fill(0)
    }
  }

  // The account's Multichain vault, unwrapped with the password for one export; the caller clears
  // `payload` once the command settles.
  private async unwrapExportVault(
    record: ActiveMultichainCredentialRecord,
    password: string
  ): Promise<Readonly<{ payload: Uint8Array; vault: ReturnType<typeof parseRawEncryptedVault> }>> {
    let payload: Uint8Array
    if (record.manifest.source === 'software') {
      if (!record.zcashEnvelope) throw new Error('Software credential envelope is incomplete')
      payload = (
        await unwrapSoftwareCredentialEnvelopePair(
          {
            zcash: record.zcashEnvelope,
            multichain: record.multichainEnvelope
          },
          password
        )
      ).multichain
    } else {
      payload = await unwrapPrivateKeyCredentialEnvelope(record.multichainEnvelope, password)
    }
    let vault: unknown
    try {
      vault = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
    } catch {
      payload.fill(0)
      throw new Error('Invalid persisted Multichain credential envelope')
    }
    try {
      return Object.freeze({ payload, vault: parseRawEncryptedVault(vault) })
    } catch (error) {
      payload.fill(0)
      throw error
    }
  }

  // Runs one export command in a Worker client of its own, which it then destroys.
  private async executeExportCommand<T>(
    command: Readonly<{
      operation: 'credential.export-private-key' | 'credential.export-task-keys'
      binding: Extract<KeyringCommandBinding, { readonly kind: 'credential' }>
      payload: KeyringCommandPayload
    }>,
    parse: (value: unknown) => T
  ): Promise<T> {
    const commandClient = new MultichainCommandClient(new BackgroundMultichainTransport(), {
      defaultTimeoutMs: 120_000,
      maxTimeoutMs: 120_000
    })
    try {
      return await commandClient.execute(command, parse)
    } finally {
      await commandClient.destroy()
    }
  }

  private async readSoftwareCredentialInventory(
    records: readonly ActiveMultichainCredentialRecord[],
    password: string
  ): Promise<readonly CredentialSessionUnlockCredential[]> {
    const inventory: CredentialSessionUnlockCredential[] = []
    for (const record of records) {
      let zcashPayload: Uint8Array | undefined
      let multichainPayload: Uint8Array
      if (record.manifest.source === 'software') {
        if (
          !record.zcashEnvelope ||
          credentialEnvelopePairFormat({
            zcash: record.zcashEnvelope,
            multichain: record.multichainEnvelope
          }) !== 'authenticated'
        ) {
          throw new Error('Active credential envelope requires authentication upgrade')
        }
        const payloads = await unwrapSoftwareCredentialEnvelopePair(
          { zcash: record.zcashEnvelope, multichain: record.multichainEnvelope },
          password
        )
        zcashPayload = payloads.zcash
        multichainPayload = payloads.multichain
      } else {
        if (record.zcashEnvelope) {
          throw new Error('Private-key CredentialSet must not contain a Zcash envelope')
        }
        multichainPayload = await unwrapPrivateKeyCredentialEnvelope(
          record.multichainEnvelope,
          password
        )
      }
      let multichainVault: unknown
      try {
        multichainVault = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(multichainPayload)
        )
      } catch {
        throw new Error('Invalid persisted Multichain credential envelope')
      }
      inventory.push(
        Object.freeze({
          keyDomainId: record.keyDomainId,
          credentialGenerationId: record.manifest.credentialGenerationId,
          ...(zcashPayload === undefined
            ? {}
            : { zcashEnvelope: decodeV1EncryptedCredentialEnvelope(zcashPayload) }),
          multichainVault: parseRawEncryptedVault(multichainVault)
        })
      )
    }
    return Object.freeze(inventory)
  }

  private async loadActiveSoftwareCredentialRecords(): Promise<
    readonly ActiveMultichainCredentialRecord[]
  > {
    return (await this.loadActiveCredentialState()).softwareRecords
  }

  private async loadActiveCredentialState(walletId?: string): Promise<
    Readonly<{
      snapshot: StorageV2Snapshot | null
      softwareRecords: readonly ActiveMultichainCredentialRecord[]
    }>
  > {
    const snapshot = await readActiveStorageV2Snapshot(this.storageRepository)
    if (!snapshot) return Object.freeze({ snapshot: null, softwareRecords: Object.freeze([]) })
    const records: ActiveMultichainCredentialRecord[] = []
    for (const keyDomain of snapshot.keyDomains) {
      if (walletId && keyDomain.id !== walletId) continue
      if (keyDomain.source.kind !== 'software' && keyDomain.source.kind !== 'private-key') continue
      const activation = await this.credentialRepository.validateForActivation(
        keyDomain.credentialRef,
        keyDomain.id
      )
      if (activation.status !== 'active' || !activation.record) {
        throw new Error(`CredentialSet is not active: ${activation.status}`)
      }
      const { manifest } = activation.record
      if (manifest.source !== keyDomain.source.kind || manifest.keyDomainId !== keyDomain.id) {
        throw new Error('Active Multichain CredentialSet binding mismatch')
      }
      const zcashMetadata = manifest.source === 'software' ? manifest.engines.zcash : undefined
      const [zcashEnvelope, multichainEnvelope] = await Promise.all([
        zcashMetadata
          ? this.credentialRepository.getEnvelope(zcashMetadata.credentialRef)
          : Promise.resolve(undefined),
        this.credentialRepository.getEnvelope(manifest.engines.multichain.credentialRef)
      ])
      if ((zcashMetadata && !zcashEnvelope) || !multichainEnvelope) {
        throw new Error('Active Multichain CredentialSet is missing an engine envelope')
      }
      if (
        (zcashEnvelope && zcashEnvelope.aad.keyDomainId !== keyDomain.id) ||
        multichainEnvelope.aad.keyDomainId !== keyDomain.id ||
        (zcashEnvelope &&
          zcashEnvelope.aad.credentialGenerationId !== manifest.credentialGenerationId) ||
        multichainEnvelope.aad.credentialGenerationId !== manifest.credentialGenerationId
      ) {
        throw new Error('Active credential envelope binding mismatch')
      }
      records.push(
        Object.freeze({
          keyDomainId: keyDomain.id,
          manifest,
          ...(zcashEnvelope == null ? {} : { zcashEnvelope }),
          multichainEnvelope
        })
      )
    }
    return Object.freeze({ snapshot, softwareRecords: Object.freeze(records) })
  }

  private async upgradeLegacyCredentialAuthentication(password: string): Promise<string | null> {
    const records = (await this.loadActiveSoftwareCredentialRecords()).filter(
      (
        record
      ): record is ActiveMultichainCredentialRecord & {
        readonly manifest: Extract<CredentialSetManifest, { readonly source: 'software' }>
        readonly zcashEnvelope: EncryptedCredentialEnvelopeRecord
      } => record.manifest.source === 'software' && record.zcashEnvelope !== undefined
    )
    const legacy = records.find(
      record =>
        credentialEnvelopePairFormat({
          zcash: record.zcashEnvelope,
          multichain: record.multichainEnvelope
        }) === 'legacy'
    )
    if (!legacy) return null
    const inspected = await SecureStorage.inspectEnvelope(
      decodeV1EncryptedCredentialEnvelope(legacy.zcashEnvelope.encryptedPayload),
      password
    )
    if (inspected.status === 'wrong_password') throw new CredentialAuthenticationError()
    if (inspected.status !== 'valid') throw new Error('Invalid stored software credential')
    const pointer = await this.storageRepository.getActivePointer()
    if (!pointer) throw new Error('Storage V2 is not active')
    const snapshot = await this.storageRepository.getSnapshot(pointer.generationId)
    if (!snapshot) throw new Error('Active Storage V2 generation is missing')
    const result = await this.passwordChange.changePassword({
      currentPassword: password,
      newPassword: password,
      chains: resolveChainProfile(snapshot)
    })
    return result.generationId
  }

  private async readPersistedEvmNetworkChainIds(): Promise<readonly string[]> {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    return resolvePersistedEvmNetworkChainIds(stored[SETTINGS_STORAGE_KEY])
  }

  private async readCurrentEvmNetworkChainIds(): Promise<readonly string[]> {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    return resolveEvmNetworkCatalog(
      DEFAULT_NETWORK,
      resolvePersistedNetworkChainEndpointSettings(stored[SETTINGS_STORAGE_KEY], DEFAULT_NETWORK)
    ).map(network => network.chainId)
  }
}

export const credentialLifecycle = new CredentialLifecycleCoordinator()
