import assert from 'node:assert/strict'
import { it } from 'node:test'
import { secp256k1 } from '@noble/curves/secp256k1'
import { publicKeyToAddress } from 'viem/accounts'
import { excludeNativeV2HardwareShadows } from '../../../src/infrastructure/persistence/migrations/retained-v1-discovery.ts'
import { inventoryAlreadyMatches } from '../../../src/infrastructure/keyring/migration/retained-v1-inventory-support.ts'
import { reconcileActiveHardwareCredentials } from '../../../src/infrastructure/keyring/migration/hardware-credential-reconciliation.ts'
import { createLedgerMultichainHardwareCredential } from '../../../src/core/wallet/ledger-hardware-credential.ts'
import { SecureStorage } from '../../../src/core/wallet/secure-storage.ts'
import { readActiveLedgerHardwareCredential } from '../../../src/infrastructure/keyring/active-hardware-credential-inventory.ts'
import { LedgerHardwareProvisioningCoordinator } from '../../../src/infrastructure/keyring/ledger-hardware-provisioning-coordinator.ts'
import { InMemoryCredentialRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-credential-repository.ts'

const software = {
  id: 'software-wallet',
  displayName: 'Software',
  keySource: 'software',
  credentialStorageKey: 'seed_software-wallet',
  createdAt: 1,
  accounts: [{ id: 'software-account', displayName: 'Software account', accountIndex: 0 }]
}
const nativeLedgerShadow = {
  id: 'wallet:ledger-v3:device',
  displayName: 'Ledger',
  keySource: 'ledger',
  credentialStorageKey: 'hw_wallet:ledger-v3:device',
  createdAt: 2,
  accounts: [{ id: 'ledger-account', displayName: 'Ledger account', accountIndex: 0 }]
}
const nativeLedgerKeyDomain = {
  id: nativeLedgerShadow.id,
  displayName: nativeLedgerShadow.displayName,
  source: { kind: 'hardware', vendor: 'ledger' }
}
const nativeLedgerAccount = {
  id: 'ledger-account',
  keyDomainId: nativeLedgerShadow.id,
  displayName: 'Ledger account',
  accountIndex: 3
}
const snapshot = {
  manifest: { activeAccount: { keyDomainId: nativeLedgerShadow.id, accountId: 'ledger-account' } },
  keyDomains: [
    { id: software.id, displayName: software.displayName, source: { kind: 'software' } },
    nativeLedgerKeyDomain
  ],
  accounts: [
    {
      id: 'software-account',
      keyDomainId: software.id,
      displayName: 'Software account',
      accountIndex: 0
    },
    nativeLedgerAccount
  ]
}

it('reconciles retained software without treating a native Ledger Zcash projection as V1', async () => {
  const discovery = {
    status: 'ready',
    source: 'wallet_state',
    currentWalletId: nativeLedgerShadow.id,
    currentAccountId: nativeLedgerAccount.id,
    wallets: [software, nativeLedgerShadow],
    issues: []
  }
  const retained = excludeNativeV2HardwareShadows(discovery, snapshot)
  assert.deepEqual(
    retained.wallets.map(wallet => wallet.id),
    [software.id]
  )
  assert.equal(retained.currentWalletId, nativeLedgerShadow.id)
  assert.equal(retained.currentAccountId, nativeLedgerAccount.id)

  await reconcileActiveHardwareCredentials(
    new Proxy(
      {},
      {
        get: () => {
          throw new Error('Native credential must use V2 verification')
        }
      }
    ),
    snapshot,
    retained,
    {},
    'test-password',
    { allowRemovedWallets: true }
  )
  assert.equal(
    inventoryAlreadyMatches(snapshot, retained, [
      { wallet: software, existingCredentialSet: {}, newAccounts: [] }
    ]),
    true
  )
})

it('retains legacy hardware and mismatched native IDs for V1 reconciliation', () => {
  const legacyHardware = { ...nativeLedgerShadow, id: 'legacy-ledger' }
  const discovery = {
    status: 'ready',
    source: 'wallet_state',
    currentWalletId: software.id,
    currentAccountId: 'software-account',
    wallets: [software, legacyHardware, nativeLedgerShadow],
    issues: []
  }
  const retained = excludeNativeV2HardwareShadows(discovery, snapshot)
  assert.deepEqual(
    retained.wallets.map(wallet => wallet.id),
    [software.id, legacyHardware.id]
  )
  assert.equal(
    excludeNativeV2HardwareShadows(discovery, {
      ...snapshot,
      keyDomains: snapshot.keyDomains.map(keyDomain =>
        keyDomain.id === nativeLedgerShadow.id
          ? { ...nativeLedgerKeyDomain, source: { kind: 'hardware', vendor: 'keystone' } }
          : keyDomain
      )
    }).wallets.length,
    3
  )
})

class MemoryStorage {
  pointer = null
  snapshots = new Map()
  async getActivePointer() {
    return this.pointer
  }
  async getSnapshot(id) {
    return this.snapshots.get(id) ?? null
  }
  async stage(snapshot) {
    const current = this.snapshots.get(snapshot.manifest.generationId)
    if (current && JSON.stringify(current) !== JSON.stringify(snapshot))
      throw new Error('generation conflict')
    this.snapshots.set(snapshot.manifest.generationId, snapshot)
  }
  async commit(pointer, expected) {
    if ((this.pointer?.generationId ?? null) !== expected) return 'active-generation-changed'
    this.pointer = pointer
    return 'committed'
  }
  async discardUncommittedGeneration(id) {
    this.snapshots.delete(id)
  }
}

const remappedEvmKey = `0x${secp256k1
  .getPublicKey(new Uint8Array(32).fill(3), false)
  .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')}`
const remappedEvmAddress = publicKeyToAddress(remappedEvmKey).toLowerCase()
const remappedUfvk = 'uview1public-unfunded-vector'
const remappedAddresses = {
  transparent: 't1retained',
  shielded: 'u1retained-shielded',
  fullUnified: 'u1retained-full'
}

function remappedCredential(accounts) {
  return createLedgerMultichainHardwareCredential({
    accounts,
    deviceModel: 'nanoX',
    deviceName: 'Ledger Nano X'
  })
}

async function remappedLedgerWallet() {
  const password = 'test-ledger-password'
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_000
  })
  const evm = {
    family: 'evm',
    accountIndex: 0,
    derivationPath: "m/44'/60'/22'/0/0",
    publicKey: remappedEvmKey,
    address: remappedEvmAddress
  }
  const zcash = {
    family: 'zcash',
    accountIndex: 0,
    derivationPath: "m/32'/133'/22'",
    network: 'mainnet',
    ufvk: remappedUfvk,
    accountHdIndex: 22
  }
  const created = await coordinator.provision({
    credential: remappedCredential([evm]),
    displayName: 'Ledger',
    password,
    network: 'mainnet'
  })
  const upgraded = await coordinator.provision({
    credential: remappedCredential([evm, zcash]),
    displayName: 'Ledger',
    password,
    network: 'mainnet',
    existingKeyDomainId: created.keyDomainId,
    anchorProof: evm,
    zcashProjection: {
      accountId: created.accountIds[0],
      accountIndex: 0,
      addresses: remappedAddresses
    }
  })
  const snapshot = await storageRepository.getSnapshot(upgraded.generationId)
  const accountId = created.accountIds[0]
  const stored = await readActiveLedgerHardwareCredential(
    credentialRepository,
    snapshot,
    upgraded.keyDomainId,
    password
  )
  const storedZcash = stored.accountExport.accounts.find(account => account.family === 'zcash')
  assert.equal(stored.schemaVersion, 3)
  assert.equal(storedZcash.accountIndex, 0)
  assert.equal(storedZcash.accountHdIndex, 22)
  assert.equal(snapshot.accounts.find(account => account.id === accountId).accountIndex, 0)
  const discovery = {
    status: 'ready',
    source: 'wallet_state',
    currentWalletId: upgraded.keyDomainId,
    currentAccountId: accountId,
    wallets: [
      {
        id: upgraded.keyDomainId,
        displayName: 'Ledger',
        keySource: 'ledger',
        credentialStorageKey: `hw_${upgraded.keyDomainId}`,
        createdAt: 1_700_000_000_000,
        accounts: [
          {
            id: accountId,
            displayName: 'Account 1',
            accountIndex: 22,
            birthdayHeight: 0,
            addresses: remappedAddresses,
            createdAt: 1_700_000_000_000
          }
        ]
      }
    ],
    issues: []
  }
  const credentialEnvelopes = {
    [discovery.wallets[0].credentialStorageKey]: await SecureStorage.encrypt(
      JSON.stringify(stored),
      password
    )
  }
  return { credentialRepository, snapshot, discovery, credentialEnvelopes, password }
}

it('reconciles a Ledger wallet whose ZIP-32 index was stored as logical zero', async () => {
  const { credentialRepository, snapshot, discovery, credentialEnvelopes, password } =
    await remappedLedgerWallet()
  assert.equal(discovery.wallets[0].accounts[0].accountIndex, 22)
  assert.equal(discovery.wallets[0].accounts[0].id, snapshot.accounts[0].id)

  await reconcileActiveHardwareCredentials(
    credentialRepository,
    snapshot,
    discovery,
    credentialEnvelopes,
    password
  )
})

it('rejects a remapped Ledger wallet when the Zcash addresses differ', async () => {
  const { credentialRepository, snapshot, discovery, credentialEnvelopes, password } =
    await remappedLedgerWallet()
  const drifted = {
    ...discovery,
    wallets: discovery.wallets.map(wallet => ({
      ...wallet,
      accounts: wallet.accounts.map(account => ({
        ...account,
        addresses: { ...account.addresses, transparent: 't1substituted' }
      }))
    }))
  }

  await assert.rejects(
    () =>
      reconcileActiveHardwareCredentials(
        credentialRepository,
        snapshot,
        drifted,
        credentialEnvelopes,
        password
      ),
    /Retained V1 hardware Address metadata mismatch/
  )
})
