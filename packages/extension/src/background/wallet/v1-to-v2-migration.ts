import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import { parseStoredHardwareCredential } from '@/core/wallet/hardware-wallet-data'
import { parseV1EncryptedCredentialEnvelope } from '@/infrastructure/keyring/migration/v1-credential-envelope'
import { CredentialAuthenticationError } from '@/infrastructure/keyring/credential-envelope-authentication'
import {
  CredentialRemovalCoordinator,
  KeystoneHardwareMigrationCoordinator,
  MixedRetainedV1MigrationCoordinator,
  reconcileActiveHardwareCredentials,
  RetainedV1HardwareInventoryCoordinator,
  RetainedV1MigrationCoordinator,
  RetainedV1ReconciliationCoordinator
} from '@/infrastructure/keyring/migration'
import { IncompatibleRetainedHardwareWalletError } from '@/infrastructure/keyring/migration/keystone-hardware-verification'
import {
  discoverV1Metadata,
  excludeNativeV2HardwareShadows,
  fingerprintV1Source,
  LEGACY_WALLET_DATA_KEY,
  LEGACY_WALLET_DATA_MIGRATION_KEY,
  migrateLegacyWalletData,
  type V1MetadataDiscovery
} from '@/infrastructure/persistence/migrations'
import {
  discoveriesMatch,
  markIncompatibleRetainedHardwareWallet,
  migrateRetainedV1NetworkSelections
} from '@/infrastructure/persistence/migrations/legacy-wallet-data-migration'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import {
  getAccountDeletionRecord,
  getWalletDeletionRecord,
  matchesRemovalScope,
  withMetadataLock
} from '@/lib/wallet-metadata-storage'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import {
  credentialLifecycle,
  getProvisioningChainProfile,
  resolveChainProfile,
  type WalletUpgrade
} from './credential-lifecycle'
import {
  OffscreenCompatibilityWorkerPort,
  OffscreenKeystoneZcashVerificationPort
} from '../chains/zcash/offscreen-compatibility-worker'

const migrationKey = 'wallet_v1_migration_complete'
const storageRepository = new IndexedDbStorageV2Repository()
const credentialRepository = new IndexedDbCredentialRepository()
const repositories = { storageRepository, credentialRepository }
type Local = Readonly<Record<string, unknown>>

const isCredentialKey = (key: string) => key.startsWith('seed_') || key.startsWith('hw_')
const credentialKeys = (walletId: string) => [`seed_${walletId}`, `hw_${walletId}`]

export default {
  prepare: prepareV1Metadata,
  unlock: migrateV1ToV2IfNeeded,
  blocksSetup: local => !!local.walletData || Object.keys(local).some(isCredentialKey),
  async hasCredentials(walletId) {
    return Object.keys(await chrome.storage.local.get(credentialKeys(walletId))).length > 0
  },
  removeWallet: walletId => chrome.storage.local.remove(credentialKeys(walletId)),
  async reset() {
    const keys = Object.keys(await chrome.storage.local.get(null)).filter(isCredentialKey)
    await chrome.storage.local.remove([
      ...keys,
      LEGACY_WALLET_DATA_KEY,
      LEGACY_WALLET_DATA_MIGRATION_KEY,
      migrationKey
    ])
  }
} satisfies WalletUpgrade

async function prepareV1Metadata(): Promise<void> {
  const local = await chrome.storage.local.get([migrationKey, 'walletData'])
  if (local[migrationKey]) return
  if (local.walletData) {
    const result = await withMetadataLock(() =>
      migrateLegacyWalletData({
        getAll: () => chrome.storage.local.get(null),
        set: values => chrome.storage.local.set(values)
      })
    )
    if (result.status === 'quarantined') throw new Error('Legacy wallet metadata is unavailable')
    if (result.status === 'retained') await rehydrateWalletStore()
  }
  if (await migrateRetainedV1NetworkSelections()) await rehydrateWalletStore()
}

async function migrateInventory(local: Local, discovery: V1MetadataDiscovery, password: string) {
  const compatibilityWorker = new OffscreenCompatibilityWorkerPort()
  const network = getProvisioningChainProfile().zcashNetwork
  await new CredentialRemovalCoordinator({
    ...repositories,
    compatibilityWorker
  }).resumePendingRemoval(password, network, async (target, snapshot, generation) => {
    const walletId = target.keyDomainId
    const wallet = discovery.wallets.find(item => item.id === walletId)
    const accounts = snapshot.accounts.filter(item => item.keyDomainId === walletId)
    if (target.kind === 'wallet') {
      const record = await getWalletDeletionRecord(walletId)
      if (
        !wallet &&
        !discovery.reconnectWalletIds?.includes(walletId) &&
        record?.credentialGenerationId === generation &&
        matchesRemovalScope(accounts, record.accountIds)
      )
        return
    } else {
      const record = await getAccountDeletionRecord(walletId, target.accountId, network)
      const account = accounts.find(item => item.id === target.accountId)
      if (
        wallet &&
        account &&
        record?.credentialGenerationId === generation &&
        record.derivationIndex === account.accountIndex &&
        !wallet.accounts.some(
          item => item.id === account.id || item.accountIndex === account.accountIndex
        )
      )
        return
    }
    throw new Error('Pending removal does not match the confirmed deletion')
  })
  const snapshot = await readActiveStorageV2Snapshot(storageRepository)
  if (snapshot) discovery = excludeNativeV2HardwareShadows(discovery, snapshot)
  const software = discovery.wallets.some(wallet => wallet.keySource === 'software')
  const hardware = discovery.wallets.some(wallet => wallet.keySource !== 'software')
  const input = {
    discovery,
    credentialEnvelopes: local,
    password,
    chains: snapshot ? resolveChainProfile(snapshot) : getProvisioningChainProfile()
  }
  const verifier = new OffscreenKeystoneZcashVerificationPort()
  if (!snapshot) {
    const coordinator = !hardware
      ? new RetainedV1MigrationCoordinator({ ...repositories, compatibilityWorker })
      : software
        ? new MixedRetainedV1MigrationCoordinator({
            ...repositories,
            compatibilityWorker,
            keystoneVerifier: verifier
          })
        : new KeystoneHardwareMigrationCoordinator({ ...repositories, verifier })
    await coordinator.migrate(input)
    return 'migrated'
  }
  if (hardware) {
    await new RetainedV1HardwareInventoryCoordinator({ ...repositories, verifier }).synchronize(
      input
    )
  }
  if (software) {
    const result = await new RetainedV1ReconciliationCoordinator({
      ...repositories,
      compatibilityWorker
    }).synchronize(input)
    return result.status
  }
  const active = await readActiveStorageV2Snapshot(storageRepository)
  if (!active) throw new Error('Active hardware inventory is unavailable')
  if (hardware)
    await reconcileActiveHardwareCredentials(
      credentialRepository,
      active,
      discovery,
      local,
      password
    )
  return 'already-migrated'
}

async function verifiedCopies(local: Local, discovery: V1MetadataDiscovery, password: string) {
  const snapshot = await readActiveStorageV2Snapshot(storageRepository)
  if (!snapshot) throw new Error('Migrated wallet storage is unavailable')
  const copies: Record<string, string> = {}
  for (const wallet of discovery.wallets) {
    const domain = snapshot.keyDomains.find(item => item.id === wallet.id)
    const accounts = snapshot.accounts.filter(item => item.keyDomainId === wallet.id)
    if (
      !domain ||
      (domain.source.kind === 'hardware' ? domain.source.vendor : domain.source.kind) !==
        wallet.keySource ||
      !wallet.accounts.every(account =>
        accounts.some(item => item.id === account.id && item.accountIndex === account.accountIndex)
      )
    ) {
      throw new Error('Migrated wallet identity mismatch')
    }
    const key = wallet.credentialStorageKey
    const original = await SecureStorage.inspectEnvelope(
      parseV1EncryptedCredentialEnvelope(local[key]),
      password
    )
    if (original.status !== 'valid') continue
    if (wallet.keySource === 'software') {
      const seed = await credentialLifecycle.loadWalletSeedPhrase(wallet.id, password)
      if (
        !seed ||
        !original.data ||
        typeof original.data !== 'object' ||
        !('seedPhrase' in original.data) ||
        original.data.seedPhrase !== seed
      )
        continue
    } else {
      const active = await credentialLifecycle.inspectWalletCredential(wallet.id, true, password)
      if (
        active.status !== 'valid' ||
        JSON.stringify(parseStoredHardwareCredential(original.data)) !== JSON.stringify(active.data)
      )
        continue
    }
    copies[key] = await fingerprintV1Source([domain.credentialRef, local[key]])
  }
  if (
    local.walletData &&
    Object.keys(copies).length === discovery.wallets.length &&
    !discovery.reconnectWalletIds?.length &&
    discoveriesMatch(discoverV1Metadata({ ...local, wallet_state: undefined }), discovery)
  ) {
    copies.walletData = await fingerprintV1Source(local.walletData)
  }
  return copies
}

async function cleanup(copies: Local, firstRun: boolean) {
  await withMetadataLock(async () => {
    const snapshot = await readActiveStorageV2Snapshot(storageRepository)
    if (!snapshot?.keyDomains.length) return
    if (firstRun) await chrome.storage.local.set({ [migrationKey]: copies })
    for (const operation of ['create', 'import', 'migrate', 'remove', 'change-password'] as const) {
      if (await credentialRepository.findIncompleteJournal(operation)) return
    }
    const local = await chrome.storage.local.get(Object.keys(copies))
    const keys: string[] = []
    for (const domain of snapshot.keyDomains) {
      if (domain.source.kind === 'private-key') continue
      const key = `${domain.source.kind === 'software' ? 'seed' : 'hw'}_${domain.id}`
      if (!copies[key] || !local[key]) continue
      if ((await fingerprintV1Source([domain.credentialRef, local[key]])) !== copies[key]) return
      const activation = await credentialRepository.validateForActivation(
        domain.credentialRef,
        domain.id
      )
      if (activation.status !== 'active') return
      keys.push(key)
    }
    if (
      copies.walletData &&
      local.walletData &&
      Object.keys(copies).every(key => key === 'walletData' || !local[key] || keys.includes(key)) &&
      (await fingerprintV1Source(local.walletData)) === copies.walletData
    )
      keys.push('walletData')
    if (
      (await storageRepository.getActivePointer())?.generationId !== snapshot.manifest.generationId
    )
      return
    const current = await chrome.storage.local.get(keys)
    if (keys.some(key => JSON.stringify(local[key]) !== JSON.stringify(current[key]))) return
    if (keys.length) await chrome.storage.local.remove(keys)
    await chrome.storage.local.set({ [migrationKey]: true })
  })
}

async function migrateV1ToV2IfNeeded<Result extends { success: boolean }>(
  password: string,
  unlock: () => Promise<Result>
) {
  const completed = (await chrome.storage.local.get(migrationKey))[migrationKey]
  if (completed === true) return unlock()
  if (completed && typeof completed === 'object') {
    const result = await unlock()
    if (result.success) await cleanup(completed, false).catch(deferCleanup)
    return result
  }
  const keys = useWalletStore
    .getState()
    .wallets.filter(wallet => wallet.seedPhraseKey !== `v2:${wallet.id}`)
    .map(
      wallet =>
        `${wallet.keySource === 'ledger' || wallet.keySource === 'keystone' ? 'hw' : 'seed'}_${wallet.id}`
    )
  if (!keys.length || !Object.keys(await chrome.storage.local.get(keys)).length) return unlock()
  while (true) {
    const local = await chrome.storage.local.get(null)
    const source = discoverV1Metadata(local)
    const discovery = withDefaultSelection(source)
    if (!discovery.wallets.length && discovery.reconnectWalletIds?.length)
      return { success: false, needsHardwareReconnect: true } as const
    if (discovery.status !== 'ready') throw new Error('Legacy wallet inventory is incomplete')
    if (await credentialRepository.findIncompleteJournal('change-password')) {
      const result = await unlock()
      if (result.success)
        await cleanup(await verifiedCopies(local, discovery, password), true).catch(deferCleanup)
      return result
    }
    const selected =
      discovery.wallets.find(wallet => wallet.id === discovery.currentWalletId) ??
      discovery.wallets[0]
    const inspection = await SecureStorage.inspectEnvelope(
      parseV1EncryptedCredentialEnvelope(local[selected.credentialStorageKey]),
      password
    )
    if (inspection.status === 'wrong_password') throw new CredentialAuthenticationError()
    if (inspection.status !== 'valid') throw new Error('Invalid legacy credential')
    let status: string
    try {
      status = await migrateInventory(local, discovery, password)
      await credentialLifecycle.synchronizeEvmNetworkMetadata()
    } catch (error) {
      if (!(error instanceof IncompatibleRetainedHardwareWalletError)) throw error
      const wallet = discovery.wallets.find(item => item.id === error.walletId)
      const snapshot = await readActiveStorageV2Snapshot(storageRepository)
      if (
        !wallet ||
        wallet.keySource === 'software' ||
        snapshot?.keyDomains.some(item => item.id === wallet.id)
      )
        throw error
      if (
        !(await markIncompatibleRetainedHardwareWallet(
          wallet.id,
          wallet.keySource,
          local.wallet_state,
          local[wallet.credentialStorageKey]
        ))
      )
        throw error
      await rehydrateWalletStore()
      continue
    }
    const result = await unlock()
    if (!result.success) return result
    const copies = await verifiedCopies(local, discovery, password)
    await cleanup(copies, true).catch(deferCleanup)
    return { ...result, credentialStatus: status }
  }
}

function deferCleanup() {
  console.warn('[Wallet] Legacy copy cleanup deferred')
}

function withDefaultSelection(discovery: V1MetadataDiscovery): V1MetadataDiscovery {
  if (discovery.status !== 'ready' || (discovery.currentWalletId && discovery.currentAccountId))
    return discovery
  const wallet =
    discovery.wallets.find(item => item.id === discovery.currentWalletId) ?? discovery.wallets[0]
  return { ...discovery, currentWalletId: wallet.id, currentAccountId: wallet.accounts[0].id }
}
