import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'

import { createNearAccessKeyStore } from '../../../src/core/chains/near/access-keys/index.ts'
import { encodeNearBase58 } from '../../../src/core/chains/near/identifiers.ts'
import { parseNearAnyPublicKey } from '../../../src/core/chains/near/keys/public-key.ts'
import {
  mlDsaPrivateKeyDerivationRequests,
  mlDsaPrivateKeyExportField,
  nearPrivateKeyExportField,
  privateKeyWalletIdentityPreimage
} from '../../../src/core/keyring/application/private-key-near-import.ts'
import { getNearNetworkConfig } from '../../../src/config/networks.ts'
import { PrivateKeyProvisioningCoordinator } from '../../../src/infrastructure/keyring/private-key-provisioning-coordinator.ts'
import { InMemoryCredentialRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-credential-repository.ts'
import { parseTrustedExtensionRuntimeMessage } from '../../../src/lib/runtime-message-security.ts'
import { isValidPrivateKeyExport } from '../../../src/services/wallet/private-key-export.ts'
import { privateKeyNearImportMessages } from '../../../src/services/wallet/private-key-near-import.ts'
import { createNearIdentityPin } from '../../../src/background/chains/near/near-identity-pin.ts'

const PASSWORD = 'synthetic-near-private-key-password'
const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const IMPLICIT = '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'
const ALICE = 'alice.near'
const BOB = 'bob.near'
const CHAIN_ID = getNearNetworkConfig('mainnet').chainId
const VAULT = {
  version: 1,
  kdf: 'argon2id',
  kdfParams: { memoryKib: 19 * 1024, iterations: 2, parallelism: 1 },
  cipher: 'xchacha20poly1305',
  salt: '11'.repeat(16),
  nonce: '22'.repeat(24),
  ciphertext: '33'.repeat(32)
}
const ML_PUBLIC = parseNearAnyPublicKey(
  `ml-dsa-65:${encodeNearBase58(Uint8Array.from({ length: 1952 }, (_, index) => index % 251))}`
)
const ML_PRIVATE_KEY = `ml-dsa-65:${encodeNearBase58(new Uint8Array(32).fill(2))}`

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
    const previous = this.snapshots.get(snapshot.manifest.generationId)
    if (previous && JSON.stringify(previous) !== JSON.stringify(snapshot)) {
      throw new Error('Storage generation conflict')
    }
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

function walletId(publicAccounts, selection) {
  const preimage = privateKeyWalletIdentityPreimage({
    scope: { chainFamily: 'near' },
    publicAccounts,
    ...(selection === undefined ? {} : { selection })
  })
  const hash = createHash('sha256').update(JSON.stringify(preimage)).digest('hex')
  return `wallet:private-key-v2:${hash}`
}

function ed25519Harness(options = {}) {
  const credentialRepository = new InMemoryCredentialRepository()
  const storageRepository = new MemoryStorage()
  let clock = 1_700_000_000_000
  let discoveries = 0
  const coordinator = new PrivateKeyProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => ++clock,
    discoverNearAccounts: async () => {
      discoveries += 1
      return {
        implicitAccountId: IMPLICIT,
        primaryAccountId: 'other.near',
        accountIds: ['other.near', IMPLICIT]
      }
    },
    ...options
  })
  coordinator.derive = async () => ({
    vault: VAULT,
    scope: { chainFamily: 'near' },
    derived: [
      {
        chainId: CHAIN_ID,
        address: IMPLICIT,
        addressScheme: 'near',
        publicKey: PUBLIC_KEY
      }
    ]
  })
  return {
    coordinator,
    storageRepository,
    discoveries: () => discoveries,
    snapshot: async () => storageRepository.getSnapshot(storageRepository.pointer.generationId)
  }
}

function selectedInput(accountId, network = 'mainnet') {
  return {
    privateKey: 'ed25519:synthetic-near-key',
    chainFamily: 'near',
    displayName: accountId,
    nearAccountId: accountId,
    nearKeyType: 'ed25519',
    password: PASSWORD,
    network
  }
}

test('a private-key payload may be 6000 characters and 6001 is rejected', () => {
  const accepted = parseTrustedExtensionRuntimeMessage({
    type: 'IMPORT_PRIVATE_KEY_WALLET',
    privateKey: '1'.repeat(6000),
    chainFamily: 'near',
    displayName: ALICE
  })
  assert.equal(accepted.privateKey.length, 6000)
  assert.throws(
    () =>
      parseTrustedExtensionRuntimeMessage({
        type: 'PREVIEW_PRIVATE_KEY_WALLET',
        privateKey: '1'.repeat(6001),
        chainFamily: 'near'
      }),
    /schema/i
  )
})

test('each selected NEAR account becomes its own pinned wallet', async () => {
  const pins = []
  const accessKeys = createNearAccessKeyStore(
    {
      async get(keys) {
        return Object.fromEntries(
          keys.filter(key => this.values.has(key)).map(key => [key, this.values.get(key)])
        )
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) this.values.set(key, value)
      },
      values: new Map()
    },
    operation => operation()
  )
  const harness = ed25519Harness({
    writeNearIdentityPin: async input => {
      pins.push(createNearIdentityPin(input))
    },
    nearAccessKeys: accessKeys
  })
  const publicAccounts = [[CHAIN_ID, IMPLICIT, PUBLIC_KEY]]
  assert.deepEqual(
    privateKeyWalletIdentityPreimage({
      scope: { chainFamily: 'near' },
      publicAccounts,
      selection: { network: 'mainnet', nearAccountId: ALICE }
    }),
    [
      'noir-imported-private-key-public-v1',
      { chainFamily: 'near' },
      publicAccounts,
      'mainnet',
      ALICE
    ]
  )

  const alice = await harness.coordinator.provision(selectedInput(ALICE))
  const bob = await harness.coordinator.provision(selectedInput(BOB))
  const repeat = await harness.coordinator.provision(selectedInput(ALICE))
  const testnet = await harness.coordinator.provision(selectedInput(ALICE, 'testnet'))

  assert.equal(
    alice.keyDomainId,
    walletId(publicAccounts, { network: 'mainnet', nearAccountId: ALICE })
  )
  assert.equal(
    bob.keyDomainId,
    walletId(publicAccounts, { network: 'mainnet', nearAccountId: BOB })
  )
  assert.notEqual(alice.keyDomainId, bob.keyDomainId)
  assert.equal(repeat.status, 'already-committed')
  assert.equal(repeat.keyDomainId, alice.keyDomainId)
  assert.notEqual(testnet.keyDomainId, alice.keyDomainId)
  assert.equal(harness.discoveries(), 0)

  const snapshot = await harness.snapshot()
  const identities = snapshot.chainAccounts
    .filter(account => account.scope.chainId === CHAIN_ID)
    .map(account => account.identity)
  assert.deepEqual(identities, [
    { kind: 'account-identifier', value: ALICE },
    { kind: 'account-identifier', value: BOB },
    { kind: 'account-identifier', value: ALICE }
  ])
  assert.deepEqual(
    snapshot.keyDomains.map(keyDomain => keyDomain.source.nearKeyType),
    ['ed25519', 'ed25519', 'ed25519']
  )
  assert.deepEqual(
    snapshot.accounts.map(account => account.displayName),
    [ALICE, BOB, ALICE]
  )
  assert.deepEqual(
    pins.map(pin => ({
      network: pin.network,
      walletId: pin.walletId,
      address: pin.address,
      implicitAddress: pin.implicitAddress
    })),
    [
      {
        network: 'mainnet',
        walletId: alice.keyDomainId,
        address: ALICE,
        implicitAddress: IMPLICIT
      },
      {
        network: 'mainnet',
        walletId: bob.keyDomainId,
        address: BOB,
        implicitAddress: IMPLICIT
      },
      {
        network: 'mainnet',
        walletId: alice.keyDomainId,
        address: ALICE,
        implicitAddress: IMPLICIT
      }
    ]
  )
  const aliceKey = await accessKeys.read({
    walletId: alice.keyDomainId,
    accountId: alice.accountId,
    chainId: CHAIN_ID
  })
  assert.equal(aliceKey.length, 1)
  assert.equal(aliceKey[0].scheme, 'ed25519')
  assert.equal(aliceKey[0].nearAccountId, ALICE)
  assert.equal(aliceKey[0].signer.kind, 'account')
  assert.equal(aliceKey[0].addedAt, undefined)
  assert.deepEqual(
    privateKeyNearImportMessages({ privateKey: 'ed25519:key', accountIds: [ALICE, BOB] }),
    [
      {
        type: 'IMPORT_PRIVATE_KEY_WALLET',
        privateKey: 'ed25519:key',
        chainFamily: 'near',
        displayName: ALICE
      },
      {
        type: 'IMPORT_PRIVATE_KEY_WALLET',
        privateKey: 'ed25519:key',
        chainFamily: 'near',
        displayName: BOB
      }
    ]
  )
})

test('an ML-DSA private key skips NEAR discovery and derives PEA at account index 0', async () => {
  const commands = []
  const credentialRepository = new InMemoryCredentialRepository()
  const storageRepository = new MemoryStorage()
  let clock = 1_700_000_000_000
  let discoveries = 0
  const coordinator = new PrivateKeyProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => ++clock,
    discoverNearAccounts: async () => {
      discoveries += 1
      throw new Error('ML-DSA import must not discover accounts through the implicit lookup')
    },
    createCommandClient: () => ({
      async execute(request) {
        commands.push({
          operation: request.operation,
          family: request.payload.family,
          accountIndex: request.payload.accountIndex
        })
        if (request.operation === 'credential.import-private-key') return VAULT
        if (request.operation === 'credential.unlock' || request.operation === 'credential.lock') {
          return null
        }
        if (request.payload.family === 'near-ml-dsa-65') {
          return {
            chainId: CHAIN_ID,
            publicKey: ML_PUBLIC.publicKey,
            publicKeyHash: ML_PUBLIC.publicKeyHash
          }
        }
        if (request.payload.family === 'near-pea') {
          return {
            address: IMPLICIT,
            publicKey: PUBLIC_KEY,
            curve: 'ed25519',
            derivationScheme: 'pea_v2',
            parent: { accountIndex: request.payload.accountIndex },
            family: 'near',
            addressScheme: 'near'
          }
        }
        throw new Error(`Unexpected command ${request.operation} ${String(request.payload.family)}`)
      },
      async destroy() {}
    })
  })
  await assert.rejects(
    () =>
      coordinator.provision({
        privateKey: ML_PRIVATE_KEY,
        chainFamily: 'near',
        displayName: 'Imported NEAR Wallet',
        password: PASSWORD,
        network: 'mainnet'
      }),
    /Select a NEAR account/
  )
  const imported = await coordinator.provision({
    privateKey: ML_PRIVATE_KEY,
    chainFamily: 'near',
    displayName: ALICE,
    nearAccountId: ALICE,
    password: PASSWORD,
    network: 'mainnet'
  })
  const publicAccounts = [[CHAIN_ID, ML_PUBLIC.publicKeyHash, ML_PUBLIC.publicKey]]
  assert.equal(
    imported.keyDomainId,
    walletId(publicAccounts, { network: 'mainnet', nearAccountId: ALICE })
  )
  assert.equal(discoveries, 0)
  assert.deepEqual(mlDsaPrivateKeyDerivationRequests(), [
    { family: 'near-ml-dsa-65', accountIndex: 0 },
    { family: 'near-pea', accountIndex: 0 }
  ])
  assert.deepEqual(
    commands.filter(command => command.operation === 'account.derive-public'),
    [
      { operation: 'account.derive-public', family: 'near-ml-dsa-65', accountIndex: 0 },
      { operation: 'account.derive-public', family: 'near-pea', accountIndex: 0 }
    ]
  )
  const snapshot = await storageRepository.getSnapshot(storageRepository.pointer.generationId)
  assert.equal(snapshot.keyDomains[0].source.nearKeyType, 'ml-dsa-65')
  assert.deepEqual(snapshot.chainAccounts[0].identity, {
    kind: 'account-identifier',
    value: ALICE
  })
  assert.deepEqual(
    snapshot.addresses.filter(item => item.scheme === 'near').map(item => item.value),
    [ALICE]
  )
  assert.equal(
    snapshot.addresses.some(item => item.value === ML_PUBLIC.publicKeyHash),
    false
  )
  assert.deepEqual(mlDsaPrivateKeyExportField(snapshot.keyDomains[0].source), {
    nearKeyType: 'ml-dsa-65'
  })
  assert.deepEqual(mlDsaPrivateKeyExportField({ kind: 'software' }), {})
  assert.deepEqual(
    mlDsaPrivateKeyExportField({
      kind: 'private-key',
      chainFamily: 'near',
      nearKeyType: 'ed25519'
    }),
    {}
  )
  const softwareSource = { kind: 'software' }
  const mlDsaVault = { kind: 'private-key', chainFamily: 'near', nearKeyType: 'ml-dsa-65' }
  assert.deepEqual(nearPrivateKeyExportField(softwareSource, 'ml-dsa-65'), {
    nearKeyType: 'ml-dsa-65'
  })
  assert.deepEqual(nearPrivateKeyExportField(softwareSource, 'ed25519'), {})
  assert.deepEqual(nearPrivateKeyExportField(softwareSource, null), {})
  assert.deepEqual(nearPrivateKeyExportField(mlDsaVault, null), { nearKeyType: 'ml-dsa-65' })
  assert.deepEqual(nearPrivateKeyExportField(mlDsaVault, 'ed25519'), {})
  assert.equal(
    isValidPrivateKeyExport('near', { privateKey: ML_PRIVATE_KEY, format: 'near_ml_dsa_65' }),
    true
  )
  assert.equal(
    isValidPrivateKeyExport('near', {
      privateKey: ML_PRIVATE_KEY.slice(0, 40),
      format: 'near_ml_dsa_65'
    }),
    false
  )
})

test('a selected ML-DSA account is refused when candidate discovery finds no Full Access match', async () => {
  const credentialRepository = new InMemoryCredentialRepository()
  const storageRepository = new MemoryStorage()
  let clock = 1_700_000_000_000
  const coordinator = new PrivateKeyProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => ++clock,
    discoverNearAccountCandidates: async () => ({
      candidates: [],
      truncated: false,
      namedLookup: 'ready'
    }),
    createCommandClient: () => ({
      async execute(request) {
        if (request.operation === 'credential.import-private-key') return VAULT
        if (request.operation === 'credential.unlock' || request.operation === 'credential.lock') {
          return null
        }
        if (request.payload.family === 'near-ml-dsa-65') {
          return {
            chainId: CHAIN_ID,
            publicKey: ML_PUBLIC.publicKey,
            publicKeyHash: ML_PUBLIC.publicKeyHash
          }
        }
        if (request.payload.family === 'near-pea') {
          return {
            address: IMPLICIT,
            publicKey: PUBLIC_KEY,
            curve: 'ed25519',
            derivationScheme: 'pea_v2',
            parent: { accountIndex: request.payload.accountIndex },
            family: 'near',
            addressScheme: 'near'
          }
        }
        throw new Error(`Unexpected command ${request.operation} ${String(request.payload.family)}`)
      },
      async destroy() {}
    })
  })
  await assert.rejects(
    () =>
      coordinator.provision({
        privateKey: ML_PRIVATE_KEY,
        chainFamily: 'near',
        displayName: ALICE,
        nearAccountId: ALICE,
        password: PASSWORD,
        network: 'mainnet'
      }),
    /Couldn't find any account linked to that private key/
  )
  assert.equal(storageRepository.pointer, null)
})

test('a selected ML-DSA Full Access named account still imports when candidate discovery is injected', async () => {
  const credentialRepository = new InMemoryCredentialRepository()
  const storageRepository = new MemoryStorage()
  let clock = 1_700_000_000_000
  const coordinator = new PrivateKeyProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => ++clock,
    discoverNearAccountCandidates: async () => ({
      candidates: [
        {
          accountId: ALICE,
          kind: 'named',
          balanceYocto: '1',
          keySchemes: ['ml-dsa-65'],
          fullAccess: true,
          alreadyImported: false
        }
      ],
      truncated: false,
      namedLookup: 'ready'
    }),
    createCommandClient: () => ({
      async execute(request) {
        if (request.operation === 'credential.import-private-key') return VAULT
        if (request.operation === 'credential.unlock' || request.operation === 'credential.lock') {
          return null
        }
        if (request.payload.family === 'near-ml-dsa-65') {
          return {
            chainId: CHAIN_ID,
            publicKey: ML_PUBLIC.publicKey,
            publicKeyHash: ML_PUBLIC.publicKeyHash
          }
        }
        if (request.payload.family === 'near-pea') {
          return {
            address: IMPLICIT,
            publicKey: PUBLIC_KEY,
            curve: 'ed25519',
            derivationScheme: 'pea_v2',
            parent: { accountIndex: request.payload.accountIndex },
            family: 'near',
            addressScheme: 'near'
          }
        }
        throw new Error(`Unexpected command ${request.operation} ${String(request.payload.family)}`)
      },
      async destroy() {}
    })
  })
  const imported = await coordinator.provision({
    privateKey: ML_PRIVATE_KEY,
    chainFamily: 'near',
    displayName: ALICE,
    nearAccountId: ALICE,
    password: PASSWORD,
    network: 'mainnet'
  })
  assert.equal(imported.status, 'committed')
  const snapshot = await storageRepository.getSnapshot(storageRepository.pointer.generationId)
  assert.deepEqual(snapshot.chainAccounts[0].identity, {
    kind: 'account-identifier',
    value: ALICE
  })
})

test('a mnemonic wallet that already selected the named account blocks only that account', async () => {
  const harness = ed25519Harness({
    listNearIdentityPins: async () => [
      { walletId: 'wallet:mnemonic:1', accountId: 'account-1', address: ALICE }
    ],
    discoverNearAccountCandidates: async () => ({
      truncated: false,
      candidates: [
        {
          accountId: ALICE,
          kind: 'named',
          balanceYocto: '1',
          keySchemes: ['ed25519'],
          fullAccess: true,
          alreadyImported: false
        },
        {
          accountId: IMPLICIT,
          kind: 'implicit',
          balanceYocto: '0',
          keySchemes: ['ed25519'],
          fullAccess: true,
          alreadyImported: false
        }
      ]
    })
  })
  harness.storageRepository.pointer = { generationId: 'gen-1' }
  harness.storageRepository.snapshots.set('gen-1', {
    accounts: [{ id: 'account-1', keyDomainId: 'wallet:mnemonic:1' }],
    chainAccounts: [
      {
        scope: {
          keyDomainId: 'wallet:mnemonic:1',
          accountId: 'account-1',
          chainId: CHAIN_ID
        },
        identity: { kind: 'account-identifier', value: IMPLICIT }
      }
    ],
    keyDomains: []
  })
  const preview = await harness.coordinator.preview({
    privateKey: 'ed25519:synthetic-near-key',
    chainFamily: 'near',
    password: PASSWORD,
    network: 'mainnet'
  })
  const named = preview.nearDiscovery.accounts.find(account => account.accountId === ALICE)
  const implicit = preview.nearDiscovery.accounts.find(account => account.accountId === IMPLICIT)
  assert.equal(named.alreadyImported, true)
  assert.equal(named.existingWalletId, 'wallet:mnemonic:1')
  assert.equal(named.existingAccountId, 'account-1')
  assert.equal(implicit.alreadyImported, false)
  assert.equal(implicit.existingWalletId, undefined)
})
