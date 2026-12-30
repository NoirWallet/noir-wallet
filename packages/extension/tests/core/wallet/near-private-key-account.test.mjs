import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { createNearAccessKeyStore } from '../../../src/core/chains/near/access-keys/index.ts'
import { resolveNearTransferSigner } from '../../../src/core/chains/near/transfer-signer.ts'
import { parseNearAnyPublicKey } from '../../../src/core/chains/near/keys/public-key.ts'
import { nearPublicKeyFromImplicitAccountId } from '../../../src/core/chains/near/identifiers.ts'
import { getNearNetworkConfig } from '../../../src/config/networks.ts'
import { PrivateKeyProvisioningCoordinator } from '../../../src/infrastructure/keyring/private-key-provisioning-coordinator.ts'
import { InMemoryCredentialRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-credential-repository.ts'

const PASSWORD = 'synthetic-near-private-key-password'
const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const IMPLICIT = '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'
const NAMED = 'alice.near'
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

function namedDiscovery() {
  return {
    implicitAccountId: IMPLICIT,
    primaryAccountId: NAMED,
    accountIds: [NAMED, IMPLICIT]
  }
}

function fixture(discover, options = {}) {
  const credentialRepository = new InMemoryCredentialRepository()
  const storageRepository = new MemoryStorage()
  let clock = 1_700_000_000_000
  const coordinator = new PrivateKeyProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => ++clock,
    discoverNearAccounts: discover,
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
  const input = {
    privateKey: 'ed25519:synthetic-near-key',
    chainFamily: 'near',
    displayName: 'Imported NEAR Wallet',
    password: PASSWORD,
    network: 'mainnet'
  }
  return {
    credentialRepository,
    storageRepository,
    coordinator,
    input,
    snapshot: async () => storageRepository.getSnapshot(storageRepository.pointer.generationId)
  }
}

function nearBinding(snapshot) {
  const account = snapshot.chainAccounts.find(item => item.scope.chainId === CHAIN_ID)
  return {
    signerId: account.identity.value,
    addresses: snapshot.addresses
      .filter(item => item.chainAccountId === account.id)
      .map(item => ({
        value: item.value,
        preferred: item.preferredForReceive,
        purpose: item.purpose
      }))
  }
}

test('imported NEAR private key uses the verified named account as signer and keeps the implicit account', async () => {
  const named = fixture(async () => namedDiscovery())
  const implicit = fixture(async () => {
    throw new Error('NEAR account discovery failed with HTTP 503')
  })
  const imported = await named.coordinator.provision(named.input)
  const fallback = await implicit.coordinator.provision(implicit.input)

  assert.equal(imported.status, 'committed')
  assert.equal(imported.keyDomainId, fallback.keyDomainId)
  assert.deepEqual(nearBinding(await named.snapshot()), {
    signerId: NAMED,
    addresses: [
      { value: NAMED, preferred: true, purpose: 'identity' },
      { value: IMPLICIT, preferred: false, purpose: 'receive' }
    ]
  })
  assert.equal(nearBinding(await implicit.snapshot()).signerId, IMPLICIT)
})

test('NEAR private-key preview shows the named account and retains the implicit account', async () => {
  const state = fixture(async () => namedDiscovery())
  const preview = await state.coordinator.preview({
    privateKey: state.input.privateKey,
    chainFamily: 'near',
    password: PASSWORD,
    network: 'mainnet'
  })
  assert.deepEqual(
    preview.addresses.map(item => ({
      address: item.address,
      preferredForReceive: item.preferredForReceive
    })),
    [
      { address: NAMED, preferredForReceive: true },
      { address: IMPLICIT, preferredForReceive: false }
    ]
  )
})

test('failed NEAR private-key discovery stays implicit and a later unlock can adopt the named account', async () => {
  let fail = true
  const state = fixture(async () => {
    if (fail) throw new Error('NEAR account discovery failed with HTTP 503')
    return namedDiscovery()
  })
  await state.coordinator.provision(state.input)
  assert.equal(nearBinding(await state.snapshot()).signerId, IMPLICIT)

  const unchanged = await state.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.equal(unchanged.status, 'unchanged')
  assert.equal(nearBinding(await state.snapshot()).signerId, IMPLICIT)

  fail = false
  const upgraded = await state.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.deepEqual(upgraded, { status: 'synchronized', upgradedAccounts: 1 })
  assert.deepEqual(nearBinding(await state.snapshot()), {
    signerId: NAMED,
    addresses: [
      { value: NAMED, preferred: true, purpose: 'identity' },
      { value: IMPLICIT, preferred: false, purpose: 'receive' }
    ]
  })

  fail = true
  const kept = await state.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.equal(kept.status, 'unchanged')
  assert.equal(nearBinding(await state.snapshot()).signerId, NAMED)
})

test('reimporting an implicit NEAR private key upgrades it without changing the wallet id', async () => {
  const state = fixture(async () => {
    throw new Error('NEAR account discovery failed with HTTP 503')
  })
  const first = await state.coordinator.provision(state.input)
  const retry = new PrivateKeyProvisioningCoordinator({
    credentialRepository: state.credentialRepository,
    storageRepository: state.storageRepository,
    now: () => 1_800_000_000_000,
    discoverNearAccounts: async () => namedDiscovery()
  })
  retry.derive = state.coordinator.derive
  const second = await retry.provision(state.input)
  assert.equal(second.status, 'already-committed')
  assert.equal(second.keyDomainId, first.keyDomainId)
  assert.equal(second.accountId, first.accountId)
  assert.equal(nearBinding(await state.snapshot()).signerId, NAMED)
})

test('a pinned implicit NEAR account stays implicit and does not call FastNEAR again', async () => {
  let calls = 0
  let fail = true
  const state = fixture(
    async () => {
      calls += 1
      if (fail) throw new Error('NEAR account discovery failed with HTTP 503')
      return {
        implicitAccountId: IMPLICIT,
        primaryAccountId: 'other.near',
        accountIds: ['other.near', IMPLICIT]
      }
    },
    {
      readNearIdentityPin: async () => ({ address: IMPLICIT, implicitAddress: IMPLICIT })
    }
  )
  await state.coordinator.provision(state.input)
  assert.equal(nearBinding(await state.snapshot()).signerId, IMPLICIT)
  fail = false
  calls = 0
  const kept = await state.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.equal(calls, 0)
  assert.equal(kept.status, 'unchanged')
  assert.equal(nearBinding(await state.snapshot()).signerId, IMPLICIT)
})

test('reconcile uses the pinned NEAR account instead of the discovered named account', async () => {
  let calls = 0
  const state = fixture(
    async () => {
      calls += 1
      return namedDiscovery()
    },
    {
      readNearIdentityPin: async () => ({ address: 'kept.near', implicitAddress: IMPLICIT })
    }
  )
  await state.coordinator.provision(state.input)
  assert.equal(nearBinding(await state.snapshot()).signerId, NAMED)
  calls = 0
  const pinned = await state.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.equal(calls, 0)
  assert.equal(pinned.status, 'synchronized')
  assert.equal(pinned.upgradedAccounts, 1)
  assert.equal(nearBinding(await state.snapshot()).signerId, 'kept.near')
  const second = await state.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.equal(calls, 0)
  assert.equal(second.status, 'unchanged')
  assert.equal(nearBinding(await state.snapshot()).signerId, 'kept.near')
})

test('a selected ed25519 NEAR account stays preferred and keeps its implicit address', async () => {
  const state = fixture(async () => {
    throw new Error('selected import must not discover accounts')
  })
  const imported = await state.coordinator.provision({
    ...state.input,
    displayName: NAMED,
    nearAccountId: NAMED
  })
  assert.equal(imported.status, 'committed')
  assert.deepEqual(nearBinding(await state.snapshot()), {
    signerId: NAMED,
    addresses: [
      { value: NAMED, preferred: true, purpose: 'identity' },
      { value: IMPLICIT, preferred: false, purpose: 'receive' }
    ]
  })
})

function candidate(accountId, kind, overrides = {}) {
  return {
    accountId,
    kind,
    balanceYocto: '1',
    keySchemes: ['ed25519'],
    fullAccess: true,
    alreadyImported: false,
    ...overrides
  }
}

test('selected missing or unbound NEAR account fails when candidate discovery is injected', async () => {
  const missing = fixture(
    async () => {
      throw new Error('selected import must not use named discovery')
    },
    {
      discoverNearAccountCandidates: async () => ({
        candidates: [],
        truncated: false,
        namedLookup: 'ready'
      })
    }
  )
  await assert.rejects(
    () =>
      missing.coordinator.provision({
        ...missing.input,
        displayName: IMPLICIT,
        nearAccountId: IMPLICIT
      }),
    /Couldn't find any account linked to that private key/
  )
  assert.equal(missing.storageRepository.pointer, null)

  const unbound = fixture(
    async () => {
      throw new Error('selected import must not use named discovery')
    },
    {
      discoverNearAccountCandidates: async () => ({
        candidates: [candidate(NAMED, 'named', { fullAccess: false, balanceYocto: '4' })],
        truncated: false,
        namedLookup: 'ready'
      })
    }
  )
  await assert.rejects(
    () =>
      unbound.coordinator.provision({
        ...unbound.input,
        displayName: NAMED,
        nearAccountId: NAMED
      }),
    /Couldn't find any account linked to that private key/
  )
  assert.equal(unbound.storageRepository.pointer, null)
})

test('selected NEAR import refuses an unavailable named lookup without persisting a wallet', async () => {
  const state = fixture(
    async () => {
      throw new Error('selected import must not use named discovery')
    },
    {
      discoverNearAccountCandidates: async () => ({
        candidates: [candidate(NAMED, 'named')],
        truncated: false,
        namedLookup: 'unavailable'
      })
    }
  )
  await assert.rejects(
    () =>
      state.coordinator.provision({
        ...state.input,
        displayName: NAMED,
        nearAccountId: NAMED
      }),
    /Named accounts could not be loaded/
  )
  assert.equal(state.storageRepository.pointer, null)
})

test('selected existing Full Access named or implicit NEAR account still imports', async () => {
  const named = fixture(
    async () => {
      throw new Error('selected import must not use named discovery')
    },
    {
      discoverNearAccountCandidates: async () => ({
        candidates: [candidate(NAMED, 'named'), candidate(IMPLICIT, 'implicit')],
        truncated: false,
        namedLookup: 'ready'
      })
    }
  )
  const importedNamed = await named.coordinator.provision({
    ...named.input,
    displayName: NAMED,
    nearAccountId: NAMED
  })
  assert.equal(importedNamed.status, 'committed')
  assert.equal(nearBinding(await named.snapshot()).signerId, NAMED)

  const implicit = fixture(
    async () => {
      throw new Error('selected import must not use named discovery')
    },
    {
      discoverNearAccountCandidates: async () => ({
        candidates: [candidate(IMPLICIT, 'implicit', { balanceYocto: '0' })],
        truncated: false,
        namedLookup: 'ready'
      })
    }
  )
  const importedImplicit = await implicit.coordinator.provision({
    ...implicit.input,
    displayName: IMPLICIT,
    nearAccountId: IMPLICIT
  })
  assert.equal(importedImplicit.status, 'committed')
  assert.equal(nearBinding(await implicit.snapshot()).signerId, IMPLICIT)
})

test('a named-only private key uses the access-key primary and software still requires the implicit address', async () => {
  const mlDsaPublicKey = `ml-dsa-65:${'1'.repeat(1952)}`
  const mlDsa = parseNearAnyPublicKey(mlDsaPublicKey)
  if (mlDsa.scheme !== 'ml-dsa-65') throw new Error('ML-DSA fixture must be ml-dsa-65')
  const store = createNearAccessKeyStore(memoryAccessKeys(), operation => operation())
  await store.save({
    walletId: 'wallet-1',
    accountId: 'account-1',
    chainId: CHAIN_ID,
    nearAccountId: NAMED,
    scheme: 'ed25519',
    publicKey: PUBLIC_KEY,
    signer: { kind: 'account' }
  })
  await store.setPrimary('wallet-1', 'account-1', CHAIN_ID, PUBLIC_KEY)
  await store.save({
    walletId: 'wallet-1',
    accountId: 'account-ml',
    chainId: CHAIN_ID,
    nearAccountId: NAMED,
    scheme: 'ml-dsa-65',
    publicKey: mlDsa.publicKey,
    publicKeyHash: mlDsa.publicKeyHash,
    signer: { kind: 'account' }
  })
  await store.setPrimary('wallet-1', 'account-ml', CHAIN_ID, mlDsa.publicKey)

  let ed25519Wallet = null
  const ed25519 = await resolveNearTransferSigner({
    chainId: CHAIN_ID,
    walletAccountId: 'account-1',
    identityKind: 'account-identifier',
    walletKind: 'private-key',
    nearKeyType: 'ed25519',
    resolveSigner: (walletAccountId, chainId, wallet) => {
      ed25519Wallet = wallet
      return store.resolveSigner('wallet-1', walletAccountId, chainId, wallet)
    }
  })
  assert.deepEqual(ed25519Wallet, { kind: 'private-key', nearKeyType: 'ed25519' })
  assert.equal(ed25519.publicKey, PUBLIC_KEY)
  assert.equal(ed25519.resolved.scheme, 'ed25519')

  const ml = await resolveNearTransferSigner({
    chainId: CHAIN_ID,
    walletAccountId: 'account-ml',
    identityKind: 'account-identifier',
    walletKind: 'private-key',
    nearKeyType: 'ml-dsa-65',
    resolveSigner: (walletAccountId, chainId, wallet) =>
      store.resolveSigner('wallet-1', walletAccountId, chainId, wallet)
  })
  assert.equal(ml.publicKey, mlDsa.publicKey)
  assert.equal(ml.resolved.scheme, 'ml-dsa-65')

  await assert.rejects(
    () =>
      resolveNearTransferSigner({
        chainId: CHAIN_ID,
        walletAccountId: 'account-1',
        identityKind: 'account-identifier',
        walletKind: 'software',
        resolveSigner: async () => {
          throw new Error('software must not resolve without an implicit address')
        }
      }),
    /Active NEAR Account has no derived implicit address/
  )
  await assert.rejects(
    () =>
      resolveNearTransferSigner({
        chainId: CHAIN_ID,
        walletAccountId: 'account-1',
        identityKind: 'account-identifier',
        walletKind: 'hardware',
        resolveSigner: async () => {
          throw new Error('hardware must not resolve without an implicit address')
        }
      }),
    /Active NEAR Account has no derived implicit address/
  )

  let hardwareWallet = null
  const hardware = await resolveNearTransferSigner({
    chainId: CHAIN_ID,
    walletAccountId: 'account-1',
    identityKind: 'account-identifier',
    walletKind: 'hardware',
    implicitAddress: IMPLICIT,
    resolveSigner: (walletAccountId, chainId, wallet) => {
      hardwareWallet = wallet
      return store.resolveSigner('wallet-1', walletAccountId, chainId, wallet)
    }
  })
  const implicitPublicKey = nearPublicKeyFromImplicitAccountId(IMPLICIT)
  assert.deepEqual(hardwareWallet, { kind: 'hardware', ed25519PublicKey: implicitPublicKey })
  assert.equal(hardware.publicKey, implicitPublicKey)
  assert.equal(hardware.resolved.scheme, 'ed25519')

  const transfer = readFileSync(
    new URL('../../../src/background/chains/near/near-transfer.ts', import.meta.url),
    'utf8'
  )
  const signing = readFileSync(
    new URL(
      '../../../src/infrastructure/keyring/multichain/near-signing-client.ts',
      import.meta.url
    ),
    'utf8'
  )
  assert.match(transfer, /walletAccountId: account\.id/)
  assert.match(signing, /nearAccessKeys\.resolveSigner\(\s*keyDomain\.id,\s*account\.id,/s)
})

function memoryAccessKeys() {
  const data = new Map()
  return {
    async get(keys) {
      const result = {}
      for (const key of keys) {
        if (data.has(key)) result[key] = structuredClone(data.get(key))
      }
      return result
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) data.set(key, structuredClone(value))
    }
  }
}
