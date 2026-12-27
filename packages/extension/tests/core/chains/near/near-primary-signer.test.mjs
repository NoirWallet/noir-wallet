import { nearAccessKeys } from '../../../../src/infrastructure/chains/near/access-keys/storage.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  createNearAccessKeyStore,
  NEAR_FULL_ACCESS_KEYS_STORAGE_KEY
} from '../../../../src/core/chains/near/access-keys/index.ts'
import { parseNearAnyPublicKey } from '../../../../src/core/chains/near/keys/public-key.ts'

const chainId = 'near:mainnet'
const ed25519PublicKey = `ed25519:${'1'.repeat(32)}`
const otherEd25519PublicKey = 'ed25519:3StNUx6QwKCgDxygKPgFXhuaz5TVpy3t3WFg6Q9h7j2D'
const mlDsaPublicKey = `ml-dsa-65:${'1'.repeat(1952)}`
const mlDsaPublicKeyHash = mlDsaHash(mlDsaPublicKey)

function mlDsaHash(publicKey) {
  const parsed = parseNearAnyPublicKey(publicKey)
  if (parsed.scheme !== 'ml-dsa-65') throw new Error('ML-DSA fixture must be ml-dsa-65')
  return parsed.publicKeyHash
}

function memoryStorage() {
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

function openStore() {
  return createNearAccessKeyStore(memoryStorage(), operation => operation())
}

function storedMlDsa(signer) {
  return {
    walletId: 'wallet-1',
    accountId: 'account-1',
    chainId,
    nearAccountId: 'alice.near',
    scheme: 'ml-dsa-65',
    publicKey: mlDsaPublicKey,
    publicKeyHash: mlDsaPublicKeyHash,
    signer,
    addedAt: 5
  }
}

function softwareWallet(publicKey = ed25519PublicKey) {
  return { kind: 'software', ed25519PublicKey: publicKey }
}

describe('resolveNearSigner', () => {
  it('returns the primary signer and keeps both stored keys', async () => {
    const store = openStore()
    await store.save(storedMlDsa({ kind: 'wallet-seed', accountIndex: 2 }))
    await store.save({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId,
      nearAccountId: 'alice.near',
      scheme: 'ed25519',
      publicKey: ed25519PublicKey,
      signer: { kind: 'account' }
    })
    assert.deepEqual(
      (await store.read({ walletId: 'wallet-1', accountId: 'account-1', chainId }))
        .map(record => record.scheme)
        .sort(),
      ['ed25519', 'ml-dsa-65']
    )
    assert.deepEqual(
      await store.resolveSigner(
        'wallet-1',
        'account-1',
        chainId,
        softwareWallet(otherEd25519PublicKey)
      ),
      {
        scheme: 'ed25519',
        signer: { kind: 'account' },
        publicKey: otherEd25519PublicKey
      }
    )
    await store.setPrimary('wallet-1', 'account-1', chainId, mlDsaPublicKey)
    assert.deepEqual(
      (await store.read({ walletId: 'wallet-1', accountId: 'account-1', chainId }))
        .map(record => record.scheme)
        .sort(),
      ['ed25519', 'ml-dsa-65']
    )
    assert.deepEqual(
      await store.resolveSigner('wallet-1', 'account-1', chainId, softwareWallet()),
      {
        scheme: 'ml-dsa-65',
        signer: { kind: 'wallet-seed', accountIndex: 2 },
        publicKey: mlDsaPublicKey
      }
    )
    assert.deepEqual(
      await store.resolveSigner('wallet-1', 'account-1', chainId, {
        kind: 'private-key',
        nearKeyType: 'ed25519',
        ed25519PublicKey: otherEd25519PublicKey
      }),
      {
        scheme: 'ml-dsa-65',
        signer: { kind: 'wallet-seed', accountIndex: 2 },
        publicKey: mlDsaPublicKey
      }
    )
  })

  it('uses the wallet ed25519 key when that chain has no record', async () => {
    const store = openStore()
    await store.save(storedMlDsa({ kind: 'account' }))
    await store.setPrimary('wallet-1', 'account-1', chainId, mlDsaPublicKey)
    assert.deepEqual(
      await store.resolveSigner('wallet-1', 'account-1', 'near:testnet', softwareWallet()),
      {
        scheme: 'ed25519',
        signer: { kind: 'account' },
        publicKey: ed25519PublicKey
      }
    )
    const empty = openStore()
    assert.deepEqual(
      await empty.resolveSigner('wallet-1', 'account-1', chainId, {
        kind: 'hardware',
        ed25519PublicKey: otherEd25519PublicKey
      }),
      {
        scheme: 'ed25519',
        signer: { kind: 'account' },
        publicKey: otherEd25519PublicKey
      }
    )
    await assert.rejects(
      () => empty.resolveSigner('wallet-1', 'account-1', chainId),
      /wallet key is required/
    )
  })

  it('uses a private-key session nearKeyType, then vault metadata, then ed25519', async () => {
    const store = openStore()
    const session = nearKeyType => ({
      sessionId: 7,
      kind: 'private_key',
      chainFamily: 'near',
      ...(nearKeyType === undefined ? {} : { nearKeyType })
    })
    assert.deepEqual(
      await store.resolveSigner('wallet-1', 'account-1', chainId, {
        kind: 'private-key',
        ed25519PublicKey,
        session: session('ed25519'),
        nearKeyType: 'ml-dsa-65',
        mlDsaPublicKey
      }),
      { scheme: 'ed25519', signer: { kind: 'account' }, publicKey: ed25519PublicKey }
    )
    assert.deepEqual(
      await store.resolveSigner('wallet-1', 'account-1', chainId, {
        kind: 'private-key',
        session: session(undefined),
        nearKeyType: 'ml-dsa-65',
        mlDsaPublicKey
      }),
      { scheme: 'ml-dsa-65', signer: { kind: 'account' }, publicKey: mlDsaPublicKey }
    )
    assert.deepEqual(
      await store.resolveSigner('wallet-1', 'account-1', chainId, {
        kind: 'private-key',
        ed25519PublicKey,
        nearKeyType: 'ml-dsa-65',
        mlDsaPublicKey
      }),
      { scheme: 'ml-dsa-65', signer: { kind: 'account' }, publicKey: mlDsaPublicKey }
    )
    assert.deepEqual(
      await store.resolveSigner('wallet-1', 'account-1', chainId, {
        kind: 'private-key',
        ed25519PublicKey
      }),
      { scheme: 'ed25519', signer: { kind: 'account' }, publicKey: ed25519PublicKey }
    )
    await assert.rejects(() =>
      store.resolveSigner('wallet-1', 'account-1', chainId, {
        kind: 'private-key',
        ed25519PublicKey,
        session: { sessionId: 7, kind: 'private_key', chainFamily: 'eip155' }
      })
    )
    await assert.rejects(
      () =>
        store.resolveSigner('wallet-1', 'account-1', chainId, {
          kind: 'private-key',
          nearKeyType: 'ml-dsa-65'
        }),
      /ML-DSA NEAR private-key public key is required/
    )
    await assert.rejects(
      () => store.resolveSigner('wallet-1', 'account-1', chainId, { kind: 'private-key' }),
      /ed25519 NEAR wallet public key is required/
    )
    await assert.rejects(() =>
      store.resolveSigner('wallet-1', 'account-1', chainId, {
        kind: 'software',
        ed25519PublicKey,
        nearKeyType: 'ml-dsa-65'
      })
    )
  })
})

describe('chrome nearFullAccessKeys.v1', () => {
  it('resolves and deletes through chrome.storage.local and the metadata lock', async () => {
    const data = new Map([
      [
        NEAR_FULL_ACCESS_KEYS_STORAGE_KEY,
        {
          version: 1,
          records: [
            storedMlDsa({ kind: 'account' }),
            {
              ...storedMlDsa({ kind: 'account' }),
              accountId: 'account-2',
              nearAccountId: 'bob.near'
            }
          ],
          primaries: [
            {
              walletId: 'wallet-1',
              accountId: 'account-1',
              chainId,
              publicKey: mlDsaPublicKey
            }
          ]
        }
      ]
    ])
    const sets = []
    let locked = false
    const originalChrome = globalThis.chrome
    const originalLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
    Object.defineProperty(globalThis.navigator, 'locks', {
      configurable: true,
      value: {
        request: async (_name, operation) => {
          locked = true
          try {
            return await operation()
          } finally {
            locked = false
          }
        }
      }
    })
    globalThis.chrome = {
      storage: {
        local: {
          async get(keys) {
            const result = {}
            for (const key of keys) {
              if (data.has(key)) result[key] = structuredClone(data.get(key))
            }
            return result
          },
          async set(values) {
            assert.equal(locked, true)
            sets.push(structuredClone(values))
            for (const [key, value] of Object.entries(values)) data.set(key, structuredClone(value))
          }
        }
      }
    }
    try {
      assert.deepEqual(await nearAccessKeys.resolveSigner('wallet-1', 'account-1', chainId), {
        scheme: 'ml-dsa-65',
        signer: { kind: 'account' },
        publicKey: mlDsaPublicKey
      })
      assert.equal(sets.length, 0)
      await nearAccessKeys.deleteForAccount('wallet-1', 'account-1')
      assert.equal(sets.length, 1)
      assert.deepEqual(sets[0][NEAR_FULL_ACCESS_KEYS_STORAGE_KEY].records, [
        {
          ...storedMlDsa({ kind: 'account' }),
          accountId: 'account-2',
          nearAccountId: 'bob.near'
        }
      ])
      assert.deepEqual(sets[0][NEAR_FULL_ACCESS_KEYS_STORAGE_KEY].primaries, [])
      await nearAccessKeys.deleteForAccount('wallet-1', 'account-1')
      assert.equal(sets.length, 1)
    } finally {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
      if (originalLocks === undefined) delete globalThis.navigator.locks
      else Object.defineProperty(globalThis.navigator, 'locks', originalLocks)
    }
  })
})
