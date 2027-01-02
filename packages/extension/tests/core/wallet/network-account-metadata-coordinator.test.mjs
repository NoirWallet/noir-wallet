import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  NetworkAccountMetadataCoordinator,
  networkMetadataInventory
} from '../../../src/infrastructure/keyring/network-account-metadata-coordinator.ts'
import { parseStorageV2Snapshot } from '../../../src/infrastructure/persistence/schema/storage-v2-validation.ts'

const source = parseStorageV2Snapshot({
  manifest: {
    schemaVersion: 2,
    generationId: 'source',
    status: 'verified',
    sourceFingerprint: '1'.repeat(64),
    mainKeyDomainId: 'wallet:test',
    activeAccount: { keyDomainId: 'wallet:test', accountId: 'account:test' },
    counts: { keyDomains: 1, accounts: 1, chainAccounts: 0, addresses: 0 },
    createdAt: 1,
    verifiedAt: 1
  },
  keyDomains: [
    {
      id: 'wallet:test',
      credentialRef: 'credential:test',
      source: { kind: 'software', mnemonicWordCount: 12 },
      displayName: 'Wallet 1',
      createdAt: 1
    }
  ],
  accounts: [
    {
      id: 'account:test',
      keyDomainId: 'wallet:test',
      accountIndex: 0,
      displayName: 'Account 1',
      createdAt: 1
    }
  ],
  chainAccounts: [],
  addresses: []
})

function repositories(snapshot = source) {
  let active = {
    schemaVersion: 2,
    generationId: snapshot.manifest.generationId,
    sourceFingerprint: snapshot.manifest.sourceFingerprint,
    committedAt: 1
  }
  const snapshots = new Map([[snapshot.manifest.generationId, snapshot]])
  return {
    storage: {
      getActivePointer: async () => active,
      getSnapshot: async generationId => snapshots.get(generationId) ?? null,
      stage: async snapshot => snapshots.set(snapshot.manifest.generationId, snapshot),
      commit: async (pointer, expected) => {
        if (active.generationId !== expected) return 'active-generation-changed'
        active = pointer
        return 'committed'
      },
      discardUncommittedGeneration: async generationId => snapshots.delete(generationId)
    },
    readActive: () => snapshots.get(active.generationId)
  }
}

const input = {
  keyDomainId: 'wallet:test',
  accountId: 'account:test',
  accountIndex: 0,
  zcashNetwork: 'testnet',
  zcashChainId: 'bip122:05a60a92d99d85997cce3b87616c089f',
  zcashAddresses: {
    transparent: 'tmNetworkFixture',
    shielded: 'utest1NetworkFixture',
    fullUnified: 'utest1NetworkFullFixture'
  },
  bitcoin: {
    chainId: 'bip122:000000000933ea01ad0ee984209779ba',
    addressType: 'p2wpkh',
    accountIndex: 0,
    change: false,
    addressIndex: 0,
    address: 'tb1q5cyxnuxmeuwuvkwfem96llyxfqv3d8hl9r5rpt',
    addressScheme: 'bitcoin-p2wpkh',
    derivationScheme: 'bip84',
    derivationPath: "m/84'/1'/0'/0/0",
    publicKey: `0x02${'11'.repeat(32)}`,
    masterFingerprint: '0x12345678'
  },
  publicAccounts: [
    {
      family: 'solana',
      chainId: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
      address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
      publicKey: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
      derivationPath: "m/44'/501'/0'/0'"
    }
  ],
  near: {
    chainId: 'near:testnet',
    address: 'alice.testnet',
    implicitAddress: '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412',
    accountIds: [
      'alice.testnet',
      '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'
    ],
    publicKey: 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25',
    derivationPath: "m/44'/397'/0'"
  }
}

test.describe('Network Account metadata coordinator', () => {
  test('adds target Zcash, Bitcoin, Solana and NEAR ChainAccounts atomically and idempotently', async () => {
    const repository = repositories()
    const coordinator = new NetworkAccountMetadataCoordinator({
      storageRepository: repository.storage,
      credentialRepository: {},
      commitPointer: async (storage, _credentials, pointer, expected) =>
        storage.commit(pointer, expected),
      now: () => 2
    })
    await expect(coordinator.synchronize([input])).resolves.toMatchObject({
      status: 'synchronized',
      addedChainAccounts: 4
    })
    const active = repository.readActive()
    const local = {
      id: input.accountId,
      derivationIndex: input.accountIndex,
      networkAddresses: { testnet: input.zcashAddresses },
      networkBirthdayHeights: { testnet: 0 }
    }
    const check = networkMetadataInventory(active, 'testnet')
    const entry = check(input.keyDomainId, local)
    expect(entry.complete(['solana'], true, null)).toBe(true)
    expect(
      entry.complete(['solana'], true, {
        address: 'other.testnet',
        implicitAddress: input.near.implicitAddress
      })
    ).toBe(false)
    expect(
      check(input.keyDomainId, { ...local, derivationIndex: 1 }).complete(['solana'], true, null)
    ).toBe(false)
    const missingBitcoin = networkMetadataInventory(
      {
        ...active,
        addresses: active.addresses.filter(address => address.scheme !== 'bitcoin-p2wpkh')
      },
      'testnet'
    )
    expect(missingBitcoin(input.keyDomainId, local).complete(['solana'], true, null)).toBe(false)
    expect(active.chainAccounts.map(account => account.scope.chainId).sort()).toEqual([
      'bip122:000000000933ea01ad0ee984209779ba',
      'bip122:05a60a92d99d85997cce3b87616c089f',
      'near:testnet',
      'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'
    ])
    expect(active.addresses).toHaveLength(7)
    expect(
      active.addresses.filter(address => address.scheme === 'solana' || address.scheme === 'near')
    ).toEqual([
      expect.objectContaining({
        scheme: 'solana',
        value: input.publicAccounts[0].address,
        preferredForReceive: true
      }),
      expect.objectContaining({
        scheme: 'near',
        value: input.near.address,
        preferredForReceive: true
      }),
      expect.objectContaining({
        scheme: 'near',
        value: input.near.implicitAddress,
        preferredForReceive: false
      })
    ])
    await expect(coordinator.synchronize([input])).resolves.toMatchObject({
      status: 'already-synchronized',
      addedChainAccounts: 0
    })

    const missingReceive = {
      ...active,
      addresses: active.addresses.filter(address => address.scheme !== 'solana')
    }
    expect(
      networkMetadataInventory(missingReceive, 'testnet')(input.keyDomainId, local).complete(
        ['solana'],
        true,
        null
      )
    ).toBe(false)
    const partial = repositories(missingReceive)
    const repair = new NetworkAccountMetadataCoordinator({
      storageRepository: partial.storage,
      credentialRepository: {},
      commitPointer: async (storage, _credentials, pointer, expected) =>
        storage.commit(pointer, expected)
    })
    await expect(repair.synchronize([input])).resolves.toMatchObject({
      status: 'synchronized',
      addedChainAccounts: 0
    })
    const repaired = partial.readActive()
    expect(repaired.chainAccounts).toEqual(active.chainAccounts)
    expect(repaired.addresses.find(address => address.scheme === 'solana')).toEqual(
      active.addresses.find(address => address.scheme === 'solana')
    )
    expect(
      networkMetadataInventory(repaired, 'testnet')(input.keyDomainId, local).complete(
        ['solana'],
        true,
        null
      )
    ).toBe(true)
  })

  test('upgrades an existing implicit NEAR ChainAccount after automatic named-account discovery', async () => {
    const repository = repositories()
    const coordinator = new NetworkAccountMetadataCoordinator({
      storageRepository: repository.storage,
      credentialRepository: {},
      commitPointer: async (storage, _credentials, pointer, expected) =>
        storage.commit(pointer, expected),
      now: () => 2
    })
    const implicitNear = {
      ...input.near,
      address: input.near.implicitAddress,
      accountIds: [input.near.implicitAddress]
    }
    await coordinator.synchronize([{ ...input, near: implicitNear }])
    await expect(coordinator.synchronize([input])).resolves.toMatchObject({
      status: 'synchronized',
      addedChainAccounts: 0
    })

    const active = repository.readActive()
    const nearAccount = active.chainAccounts.find(
      account => account.scope.chainId === 'near:testnet'
    )
    expect(nearAccount.identity.value).toBe('alice.testnet')
    expect(
      active.addresses
        .filter(address => address.chainAccountId === nearAccount.id)
        .map(address => ({ value: address.value, preferred: address.preferredForReceive }))
    ).toEqual([
      { value: 'alice.testnet', preferred: true },
      { value: input.near.implicitAddress, preferred: false }
    ])
  })

  test('keeps a verified named NEAR account when a later lookup fails', async () => {
    const repository = repositories()
    const coordinator = new NetworkAccountMetadataCoordinator({
      storageRepository: repository.storage,
      credentialRepository: {},
      commitPointer: async (storage, _credentials, pointer, expected) =>
        storage.commit(pointer, expected),
      now: () => 2
    })
    await coordinator.synchronize([input])
    const failedLookup = {
      ...input,
      near: {
        ...input.near,
        address: input.near.implicitAddress,
        implicitAddress: input.near.implicitAddress,
        accountIds: [input.near.implicitAddress],
        namedAccountDiscovery: 'unavailable'
      }
    }
    await expect(coordinator.synchronize([failedLookup])).resolves.toMatchObject({
      status: 'already-synchronized',
      addedChainAccounts: 0
    })
    const nearAccount = repository
      .readActive()
      .chainAccounts.find(account => account.scope.chainId === 'near:testnet')
    expect(nearAccount.identity.value).toBe('alice.testnet')
  })

  test('creates the implicit NEAR account when the first named-account lookup fails', async () => {
    const repository = repositories()
    const coordinator = new NetworkAccountMetadataCoordinator({
      storageRepository: repository.storage,
      credentialRepository: {},
      commitPointer: async (storage, _credentials, pointer, expected) =>
        storage.commit(pointer, expected),
      now: () => 2
    })
    const failedLookup = {
      ...input,
      near: {
        ...input.near,
        address: input.near.implicitAddress,
        implicitAddress: input.near.implicitAddress,
        accountIds: [input.near.implicitAddress],
        namedAccountDiscovery: 'unavailable'
      }
    }
    await expect(coordinator.synchronize([failedLookup])).resolves.toMatchObject({
      status: 'synchronized',
      addedChainAccounts: 4
    })
    const nearAccount = repository
      .readActive()
      .chainAccounts.find(account => account.scope.chainId === 'near:testnet')
    expect(nearAccount.identity.value).toBe(input.near.implicitAddress)
  })

  test('rejects derivation metadata crossing the Account index', async () => {
    const repository = repositories()
    const coordinator = new NetworkAccountMetadataCoordinator({
      storageRepository: repository.storage,
      credentialRepository: {},
      commitPointer: async (storage, _credentials, pointer, expected) =>
        storage.commit(pointer, expected)
    })
    await expect(
      coordinator.synchronize([{ ...input, bitcoin: { ...input.bitcoin, accountIndex: 1 } }])
    ).rejects.toThrow('incomplete default receive addresses')
    await expect(
      coordinator.synchronize([
        {
          ...input,
          publicAccounts: [{ ...input.publicAccounts[0], derivationPath: "m/44'/501'/1'/0'" }]
        }
      ])
    ).rejects.toThrow('solana derivation index mismatch')
    await expect(
      coordinator.synchronize([
        { ...input, publicAccounts: [{ ...input.publicAccounts[0], chainId: 'solana:mainnet' }] }
      ])
    ).rejects.toThrow('solana chain does not match the target network')
  })

  test('keeps a pinned NEAR identity instead of the highest-balance named account', async () => {
    const repository = repositories()
    const changes = []
    let pin = null
    const coordinator = new NetworkAccountMetadataCoordinator({
      storageRepository: repository.storage,
      credentialRepository: {},
      commitPointer: async (storage, _credentials, pointer, expected) =>
        storage.commit(pointer, expected),
      now: () => 2,
      readNearIdentityPin: async () => pin,
      onNearIdentityChanged: async change => {
        changes.push(change)
      }
    })
    const implicit = {
      ...input.near,
      chainId: 'near:mainnet',
      address: input.near.implicitAddress,
      accountIds: [input.near.implicitAddress]
    }
    const discovered = address => ({
      ...input,
      near: {
        ...implicit,
        address,
        accountIds: [address, input.near.implicitAddress],
        namedAccountDiscovery: 'resolved'
      }
    })
    await coordinator.synchronize([{ ...input, near: implicit }])
    pin = { address: 'bob.near', implicitAddress: input.near.implicitAddress }
    await coordinator.synchronize([discovered('alice.near')])
    const nearAccount = repository
      .readActive()
      .chainAccounts.find(account => account.scope.chainId === 'near:mainnet')
    expect(Object.keys(nearAccount.identity)).toEqual(['kind', 'value'])
    expect(nearAccount.identity).toEqual({ kind: 'account-identifier', value: 'bob.near' })
    expect(
      repository
        .readActive()
        .addresses.filter(address => address.chainAccountId === nearAccount.id)
        .map(address => ({ value: address.value, preferred: address.preferredForReceive }))
    ).toEqual([
      { value: 'bob.near', preferred: true },
      { value: input.near.implicitAddress, preferred: false }
    ])
    expect(changes).toEqual([{ keyDomainId: 'wallet:test', accountId: 'account:test' }])

    await expect(coordinator.synchronize([discovered('carol.near')])).resolves.toMatchObject({
      status: 'already-synchronized'
    })
    expect(
      repository
        .readActive()
        .chainAccounts.find(account => account.scope.chainId === 'near:mainnet').identity.value
    ).toBe('bob.near')
    expect(changes).toHaveLength(1)
  })
})
