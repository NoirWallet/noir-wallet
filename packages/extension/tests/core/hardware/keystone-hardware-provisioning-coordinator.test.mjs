import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  createMultiAccountsHardwareCredential,
  createZcashHardwareCredential
} from '../../../src/core/wallet/hardware-wallet-data.ts'
import { unwrapHardwareCredentialEnvelope } from '../../../src/infrastructure/keyring/credential-envelope-authentication.ts'
import {
  KeystoneHardwareProvisioningCoordinator,
  newKeystoneZcashIdentity
} from '../../../src/infrastructure/keyring/keystone-hardware-provisioning-coordinator.ts'
import { verifyActiveHardwareCredentialInventory } from '../../../src/infrastructure/keyring/active-hardware-credential-inventory.ts'
import { CredentialPasswordChangeCoordinator } from '../../../src/infrastructure/keyring/migration/credential-password-change-coordinator.ts'
import { CredentialRemovalCoordinator } from '../../../src/infrastructure/keyring/migration/credential-removal-coordinator.ts'
import { readHardwareCredentialEnvelope } from '../../../src/infrastructure/keyring/migration/hardware-credential-password-change.ts'
import { decodeV1EncryptedCredentialEnvelope } from '../../../src/infrastructure/keyring/migration/v1-credential-envelope.ts'
import { InMemoryCredentialRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-credential-repository.ts'
import {
  HardwareEvmSigningContextResolver,
  keystonePrivateConfirmation,
  provisionHardwarePrivateAccount
} from '../../../src/infrastructure/keyring/hardware-evm-signing-context.ts'

const PASSWORD = 'keystone-provisioning-password'
const CREATED_AT = 1_700_000_000_000
const PUBLIC_KEY = '03fd433450b6924b4f7efdd5d1ed017d364be95ab2b592dc8bddb3b00c1c24f63f'
const SECOND_PUBLIC_KEY = '03f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9'
const CHAIN_CODE = '72ede7334d5acf91c6fda622c205199c595a31f9218ed30792d301d5ee9e3a88'

class MemoryStorageV2Repository {
  constructor() {
    this.pointer = null
    this.snapshots = new Map()
    this.commits = []
    this.failNextCommit = false
  }

  async getActivePointer() {
    return this.pointer
  }

  async getSnapshot(generationId) {
    return this.snapshots.get(generationId) ?? null
  }

  async stage(snapshot) {
    const current = this.snapshots.get(snapshot.manifest.generationId)
    if (current && JSON.stringify(current) !== JSON.stringify(snapshot)) {
      throw new Error('generation conflict')
    }
    this.snapshots.set(snapshot.manifest.generationId, snapshot)
  }

  async commit(pointer, expectedGenerationId) {
    if (this.failNextCommit) {
      this.failNextCommit = false
      throw new Error('injected commit failure')
    }
    if ((this.pointer?.generationId ?? null) !== expectedGenerationId) {
      return 'active-generation-changed'
    }
    this.pointer = pointer
    this.commits.push(pointer)
    return 'committed'
  }

  async discardUncommittedGeneration(generationId) {
    if (this.pointer?.generationId === generationId) throw new Error('cannot discard active')
    this.snapshots.delete(generationId)
  }
}

function multiCoinCredential({
  fingerprint = 'e9181cf3',
  publicKey = PUBLIC_KEY,
  device = 'Keystone 3 Pro',
  version = '2.0.0',
  includeBitcoin = true
} = {}) {
  const keys = [
    {
      publicKeyHex: publicKey,
      derivationPath: "m/44'/60'/0'/0/0",
      sourceFingerprintHex: fingerprint
    }
  ]
  if (includeBitcoin) {
    keys.push({
      publicKeyHex: PUBLIC_KEY,
      chainCodeHex: CHAIN_CODE,
      derivationPath: "m/84'/0'/0'",
      sourceFingerprintHex: fingerprint,
      parentFingerprintHex: '0d5de1d7'
    })
  }
  return createMultiAccountsHardwareCredential({
    type: 'multi-accounts',
    masterFingerprintHex: fingerprint,
    keys,
    device,
    version
  })
}

function setup() {
  const credentialRepository = new InMemoryCredentialRepository()
  const storageRepository = new MemoryStorageV2Repository()
  const coordinator = new KeystoneHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => CREATED_AT
  })
  return { coordinator, credentialRepository, storageRepository }
}

function input(credential = multiCoinCredential(), displayName = 'Keystone Multi-Coin') {
  return { credential, displayName, password: PASSWORD, network: 'mainnet' }
}

async function signingContext() {
  const { coordinator, credentialRepository, storageRepository } = setup()
  const credential = multiCoinCredential({
    publicKey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    includeBitcoin: false
  })
  await coordinator.provision(input(credential))
  const snapshot = await activeSnapshot(storageRepository)
  const account = snapshot.chainAccounts.find(item => item.scope.chainId === 'eip155:1')
  const credentials = {
    getUnlockEpoch: async () => 'unlocked',
    getProvisioningPassword: async () => PASSWORD
  }
  const resolver = new HardwareEvmSigningContextResolver({
    credentialRepository,
    storageRepository,
    credentials,
    network: 'mainnet'
  })
  return { account, credentials, resolver }
}

test('authenticates the stored Keystone public export and returns its exact path, address and fingerprint', async () => {
  const { account, credentials, resolver } = await signingContext()
  const expected = {
    vendor: 'keystone',
    derivationPath: "m/44'/60'/0'/0/0",
    masterFingerprintHex: 'e9181cf3',
    address: '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'
  }
  await expect(resolver.resolve(account)).resolves.toEqual(expected)
  await expect(resolver.resolve(account, 'main')).resolves.toEqual(expected)
  credentials.getProvisioningPassword = async () => 'wrong-password'
  await expect(resolver.resolve(account)).rejects.toThrow()
})

test('fails closed while locked or when the active Keystone ChainAccount was substituted', async () => {
  const { account, credentials, resolver } = await signingContext()
  await expect(
    resolver.resolve({
      ...account,
      identity: { ...account.identity, value: '0x1111111111111111111111111111111111111111' }
    })
  ).rejects.toThrow(/metadata mismatch/)
  credentials.getUnlockEpoch = async () => null
  await expect(resolver.resolve(account)).rejects.toThrow(/locked/)
})

test('requires matching Keystone Public and hardened target keys before binding across EVM chains', async context => {
  const { coordinator, credentialRepository, storageRepository } = setup()
  const credential = multiCoinCredential({
    publicKey: '02f0e62263b1f3c571b79167cd6a9a1e092abdf166fb8da0b1449b22e18bc2ca6c'
  })
  const request = { ...input(credential), evmChainIds: ['eip155:1', 'eip155:10'] }
  await coordinator.provision(request)
  const snapshot = await activeSnapshot(storageRepository)
  const [account, otherChain] = snapshot.chainAccounts.filter(item =>
    item.scope.chainId.startsWith('eip155:')
  )
  let epoch = 'unlocked'
  const options = {
    credentialRepository,
    storageRepository,
    network: 'mainnet',
    credentials: {
      getUnlockEpoch: async () => epoch,
      getProvisioningPassword: async () => PASSWORD
    }
  }
  const resolver = new HardwareEvmSigningContextResolver(options)
  const main = await resolver.resolve(account)
  const scan = {
    protocol: 'crypto-multi-accounts-v1',
    masterFingerprintHex: 'e9181cf3',
    keys: [
      {
        derivationPath: "m/44'/60'/0'",
        publicKeyHex: PUBLIC_KEY,
        chainCodeHex: CHAIN_CODE,
        sourceFingerprintHex: 'e9181cf3'
      },
      {
        derivationPath: "m/44'/60'/1000000'/0/0",
        publicKeyHex: SECOND_PUBLIC_KEY,
        sourceFingerprintHex: 'e9181cf3'
      }
    ]
  }
  const bind = (accountExport, confirmKeystone) =>
    provisionHardwarePrivateAccount(options, account, {
      epoch,
      enabled: true,
      available: () => true,
      withAccountLock: commit => commit(),
      resolveConfirmation: vendor =>
        vendor === 'keystone' &&
        keystonePrivateConfirmation(
          async () => accountExport,
          (_account, ...args) => confirmKeystone(...args)
        )
    })
  await expect(resolver.resolve(account, 'private')).rejects.toThrow(/not configured/)
  await expect(bind(credential.accountExport)).rejects.toThrow(/Incognito EVM keys/)
  await expect(bind({ ...scan, keys: [scan.keys[1]] })).rejects.toThrow(/Public address/)
  await expect(bind({ ...scan, masterFingerprintHex: '12345678' })).rejects.toThrow(/fingerprint/)
  await expect(
    bind({ ...scan, keys: [{ ...scan.keys[0], publicKeyHex: SECOND_PUBLIC_KEY }, scan.keys[1]] })
  ).rejects.toThrow(/Public address/)
  await expect(
    bind(scan, async () => {
      epoch = 'new-session'
    })
  ).rejects.toThrow(/session changed/)
  await expect(
    bind(scan, async (_candidate, _validate, expiresAt) => {
      context.mock.method(Date, 'now', () => expiresAt)
    })
  ).rejects.toThrow(/expired/)
  context.mock.restoreAll()
  expect(await resolver.readPrivateAddress(account)).toBeUndefined()
  const expected = {
    address: '0x2ef1f47e3244806c0faf4bd42d96cd1e05aeffec',
    derivationPath: "m/44'/60'/1000000'/0/0",
    masterFingerprintHex: 'e9181cf3'
  }
  const commit = storageRepository.commit.bind(storageRepository)
  context.mock.method(storageRepository, 'commit', async (...args) => {
    await commit(...args)
    throw new Error('interrupted after pointer switch')
  })
  await expect(
    bind(scan, async candidate => expect(candidate).toMatchObject(expected))
  ).rejects.toThrow(/interrupted after pointer switch/)
  context.mock.restoreAll()
  expect((await coordinator.provision(request)).status).toBe('already-committed')
  expect(await credentialRepository.findIncompleteJournal('migrate')).toBeNull()
  const reopened = new HardwareEvmSigningContextResolver(options)
  expect(await reopened.readPrivateAddress(otherChain)).toBe(expected.address)
  expect(await resolver.resolve(account, 'private')).toEqual({ vendor: 'keystone', ...expected })
  expect(await resolver.resolve(account)).toEqual(main)
  epoch = null
  await expect(reopened.readPrivateAddress(otherChain)).rejects.toThrow(/locked/)
  await expect(resolver.resolve(account)).rejects.toThrow(/locked/)
})

async function activeSnapshot(storageRepository) {
  const pointer = await storageRepository.getActivePointer()
  expect(pointer).not.toBeNull()
  const snapshot = await storageRepository.getSnapshot(pointer.generationId)
  expect(snapshot).not.toBeNull()
  return snapshot
}

test.describe('Keystone hardware provisioning coordinator', () => {
  test('binds a nonzero Zcash account to its native credential and rejects a different export on reconnect', async () => {
    const { coordinator, credentialRepository, storageRepository } = setup()
    const data = { ufvk: 'uview1keystone', seedFingerprintHex: 'ab'.repeat(32), accountHdIndex: 3 }
    const credential = createZcashHardwareCredential(data)
    const identity = await newKeystoneZcashIdentity(credential, 'mainnet')
    const request = {
      ...input(credential, 'Keystone Zcash'),
      zcashProjection: {
        ...identity,
        addresses: { fullUnified: 'u1full', shielded: 'u1shielded', transparent: 't1test' }
      }
    }
    await expect(coordinator.provision(input(credential))).rejects.toThrow(/verified Zcash/)
    const result = await coordinator.provision(request)
    const snapshot = await activeSnapshot(storageRepository)
    expect(result.keyDomainId).toBe(identity.walletId)
    expect(result.accountIds).toEqual([identity.accountId])
    expect(snapshot.accounts[0].accountIndex).toBe(3)
    expect(snapshot.chainAccounts[0]).toMatchObject({
      scope: { keyDomainId: identity.walletId, accountId: identity.accountId },
      derivation: { path: "m/32'/133'/3'" },
      identity: { value: 'u1full' }
    })
    expect(
      await verifyActiveHardwareCredentialInventory(credentialRepository, snapshot, PASSWORD)
    ).toBe(1)
    expect((await coordinator.provision(request)).status).toBe('already-committed')
    await expect(
      coordinator.provision({
        ...request,
        credential: createZcashHardwareCredential({ ...data, ufvk: 'uview1different' })
      })
    ).rejects.toThrow(/does not match/)
    expect(storageRepository.commits).toHaveLength(1)
  })

  test('reimports the same Keystone Wallet without reactivating its retired credential', async () => {
    const { coordinator, credentialRepository, storageRepository } = setup()
    const original = await coordinator.provision(input())
    const previous = (await activeSnapshot(storageRepository)).keyDomains[0].credentialRef
    const other = multiCoinCredential({
      fingerprint: '01020304',
      publicKey: SECOND_PUBLIC_KEY,
      includeBitcoin: false
    })
    await coordinator.provision(input(other, 'Second Keystone'))
    await new CredentialRemovalCoordinator({
      credentialRepository,
      storageRepository
    }).removeWallet(original.keyDomainId)
    const restored = await coordinator.provision(input())
    expect(restored.keyDomainId).toBe(original.keyDomainId)
    expect(restored.accountIds).toEqual(original.accountIds)
    const snapshot = await activeSnapshot(storageRepository)
    const current = snapshot.keyDomains.find(domain => domain.id === original.keyDomainId)
    expect(current.credentialRef).not.toBe(previous)
    const activation = await credentialRepository.validateForActivation(
      previous,
      original.keyDomainId
    )
    expect(activation.status).toBe('retired')
    expect(
      await verifyActiveHardwareCredentialInventory(credentialRepository, snapshot, PASSWORD)
    ).toBe(2)
  })

  test('atomically provisions EVM and BIP-84 Bitcoin Account 0 from one Multi-Coin QR', async () => {
    const { coordinator, credentialRepository, storageRepository } = setup()
    const credential = multiCoinCredential()

    const result = await coordinator.provision(input(credential))

    expect(result).toMatchObject({ status: 'committed' })
    expect(result.accountIds).toHaveLength(1)
    expect(storageRepository.commits).toHaveLength(1)
    const snapshot = await activeSnapshot(storageRepository)
    expect(snapshot.keyDomains).toHaveLength(1)
    expect(snapshot.keyDomains[0]).toMatchObject({
      id: result.keyDomainId,
      displayName: 'Keystone Multi-Coin',
      source: {
        kind: 'hardware',
        vendor: 'keystone',
        firmwareProfile: 'multi-coin',
        capabilities: ['bitcoin', 'evm']
      }
    })
    expect(snapshot.chainAccounts).toHaveLength(2)
    expect(snapshot.chainAccounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: expect.objectContaining({ chainId: 'eip155:1' }),
          derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" }
        }),
        expect.objectContaining({
          scope: expect.objectContaining({
            chainId: 'bip122:000000000019d6689c085ae165831e93'
          }),
          derivation: { scheme: 'bip84', path: "m/84'/0'/0'/0/0" }
        })
      ])
    )
    expect(snapshot.addresses.map(address => address.value)).toEqual([
      '0x9544A821217E12B43B907C12ad1D7A5d557F158e',
      'bc1qz7qjtsx3lq5hvf8xn0ac62uy4cs7j9vvtyva0c'
    ])

    const activation = await credentialRepository.validateForActivation(
      snapshot.keyDomains[0].credentialRef,
      result.keyDomainId
    )
    expect(activation.status).toBe('active')
    const envelope = await credentialRepository.getEnvelope(
      activation.record.manifest.engines.multichain.credentialRef
    )
    const legacy = decodeV1EncryptedCredentialEnvelope(
      await unwrapHardwareCredentialEnvelope(envelope, PASSWORD)
    )
    await expect(readHardwareCredentialEnvelope(legacy, PASSWORD)).resolves.toEqual(credential)
  })

  test('atomically provisions every configured EVM network for a Multi-Coin Wallet', async () => {
    const { coordinator, storageRepository } = setup()
    await coordinator.provision({
      ...input(),
      evmChainIds: ['eip155:1', 'eip155:56', 'eip155:31337']
    })

    const snapshot = await activeSnapshot(storageRepository)
    const evmAccounts = snapshot.chainAccounts.filter(account =>
      account.scope.chainId.startsWith('eip155:')
    )
    expect(evmAccounts.map(account => account.scope.chainId)).toEqual([
      'eip155:1',
      'eip155:56',
      'eip155:31337'
    ])
    expect(new Set(evmAccounts.map(account => account.identity.value))).toEqual(
      new Set(['0x9544A821217E12B43B907C12ad1D7A5d557F158e'])
    )
    expect(snapshot.manifest.counts).toMatchObject({ chainAccounts: 4, addresses: 4 })
  })

  test('is idempotent across firmware metadata updates and rejects a wrong password', async () => {
    const { coordinator, storageRepository } = setup()
    const first = await coordinator.provision(input())
    const updatedMetadata = multiCoinCredential({ device: 'Keystone 3', version: '2.1.0' })

    await expect(
      coordinator.provision({ ...input(updatedMetadata), password: 'wrong-password' })
    ).rejects.toThrow(/password|authentication/i)
    await expect(coordinator.provision(input(updatedMetadata))).resolves.toMatchObject({
      status: 'already-committed',
      keyDomainId: first.keyDomainId,
      transactionId: first.transactionId
    })
    expect(storageRepository.commits).toHaveLength(1)
  })

  test('authenticates the global password for a hardware-only active Wallet', async () => {
    const { coordinator, credentialRepository, storageRepository } = setup()
    await coordinator.provision(input())
    const snapshot = await activeSnapshot(storageRepository)

    await expect(
      verifyActiveHardwareCredentialInventory(credentialRepository, snapshot, PASSWORD)
    ).resolves.toBe(1)
    await expect(
      verifyActiveHardwareCredentialInventory(credentialRepository, snapshot, 'wrong-password')
    ).rejects.toThrow(/authentication|password/i)
  })

  test('changes a V2-native hardware-only Wallet password without creating retained V1 data', async () => {
    const { coordinator, credentialRepository, storageRepository } = setup()
    await coordinator.provision(input())
    const newPassword = 'updated-keystone-password'
    const passwordChange = new CredentialPasswordChangeCoordinator({
      credentialRepository,
      storageRepository,
      compatibilityWorker: {
        async migrate() {
          throw new Error('hardware-only password change must not invoke the software Worker')
        }
      },
      now: () => CREATED_AT + 1
    })

    const result = await passwordChange.changePassword({
      currentPassword: PASSWORD,
      newPassword,
      chains: {
        zcashNetwork: 'mainnet',
        zcashChainId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
        evmChainId: 'eip155:1',
        bitcoinChainId: 'bip122:000000000019d6689c085ae165831e93'
      }
    })

    expect(result.status).toBe('committed')
    const snapshot = await activeSnapshot(storageRepository)
    await expect(
      verifyActiveHardwareCredentialInventory(credentialRepository, snapshot, PASSWORD)
    ).rejects.toThrow()
    await expect(
      verifyActiveHardwareCredentialInventory(credentialRepository, snapshot, newPassword)
    ).resolves.toBe(1)
  })

  test('preserves the first hardware Wallet and returns the exact second Wallet identity', async () => {
    const { coordinator, storageRepository } = setup()
    const first = await coordinator.provision(input())
    const secondCredential = multiCoinCredential({
      fingerprint: '01020304',
      publicKey: SECOND_PUBLIC_KEY,
      includeBitcoin: false
    })
    const second = await coordinator.provision(input(secondCredential, 'Second Keystone'))

    expect(second.keyDomainId).not.toBe(first.keyDomainId)
    expect(second.transactionId).not.toBe(first.transactionId)
    const snapshot = await activeSnapshot(storageRepository)
    expect(snapshot.keyDomains.map(keyDomain => keyDomain.id)).toEqual([
      first.keyDomainId,
      second.keyDomainId
    ])
    expect(snapshot.keyDomains[1].displayName).toBe('Second Keystone')
    expect(snapshot.accounts.filter(account => account.keyDomainId === second.keyDomainId)).toEqual(
      [expect.objectContaining({ id: second.accountIds[0] })]
    )
    expect(storageRepository.commits).toHaveLength(2)
  })

  test('recovers the same journal after an interrupted atomic pointer commit', async () => {
    const { coordinator, credentialRepository, storageRepository } = setup()
    storageRepository.failNextCommit = true

    await expect(coordinator.provision(input())).rejects.toThrow('injected commit failure')
    expect(storageRepository.pointer).toBeNull()
    expect(storageRepository.snapshots.size).toBe(1)
    const incomplete = await credentialRepository.findIncompleteJournal('create')
    expect(incomplete.phase).toBe('committing')

    const recovered = await coordinator.provision(input())
    expect(recovered.status).toBe('committed')
    expect(recovered.transactionId).toBe(incomplete.transactionId)
    expect((await credentialRepository.getJournal(incomplete.transactionId)).phase).toBe('complete')
    expect(storageRepository.commits).toHaveLength(1)
  })

  test('fails before persistence when the export has no supported Account 0', async () => {
    const { coordinator, credentialRepository, storageRepository } = setup()
    const credential = createMultiAccountsHardwareCredential({
      type: 'multi-accounts',
      masterFingerprintHex: 'e9181cf3',
      keys: [
        {
          publicKeyHex: PUBLIC_KEY,
          derivationPath: "m/44'/60'/0'/0/1",
          sourceFingerprintHex: 'e9181cf3'
        }
      ]
    })

    await expect(coordinator.provision(input(credential))).rejects.toThrow(/Account 0/)
    expect(storageRepository.snapshots.size).toBe(0)
    expect(await credentialRepository.findIncompleteJournal('create')).toBeNull()
  })
})
