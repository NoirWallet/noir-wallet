import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  createNearAccessKeyStore,
  NEAR_FULL_ACCESS_KEYS_STORAGE_KEY,
  parseNearAccessKeyRecord,
  type NearAccessKeyRecord,
  type NearAccessKeyStoragePort
} from '../../../../src/core/chains/near/access-keys/index.ts'

const ED25519_A = `ed25519:${'1'.repeat(32)}`
const ED25519_B = 'ed25519:3StNUx6QwKCgDxygKPgFXhuaz5TVpy3t3WFg6Q9h7j2D'
const ML_DSA_PUBLIC_KEY = `ml-dsa-65:${'1'.repeat(1952)}`
const ML_DSA_HASH = `ml-dsa-65-hash:${'1'.repeat(32)}`
const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

function ed25519Record(overrides: Record<string, unknown> = {}): NearAccessKeyRecord {
  return parseNearAccessKeyRecord({
    walletId: 'wallet-1',
    accountId: 'account-1',
    chainId: 'near:mainnet',
    nearAccountId: 'alice.near',
    scheme: 'ed25519',
    publicKey: ED25519_A,
    signer: { kind: 'account' },
    ...overrides
  })
}

function mlDsaRecord(overrides: Record<string, unknown> = {}): NearAccessKeyRecord {
  return parseNearAccessKeyRecord({
    walletId: 'wallet-1',
    accountId: 'account-1',
    chainId: 'near:mainnet',
    nearAccountId: 'alice.near',
    scheme: 'ml-dsa-65',
    publicKey: ML_DSA_PUBLIC_KEY,
    publicKeyHash: ML_DSA_HASH,
    signer: { kind: 'wallet-seed', accountIndex: 0 },
    ...overrides
  })
}

function memoryStorage(): NearAccessKeyStoragePort & {
  sets: number
  snapshot(): unknown
} {
  const data = new Map<string, unknown>()
  return {
    sets: 0,
    async get(keys) {
      const result: Record<string, unknown> = {}
      for (const key of keys) {
        if (data.has(key)) result[key] = structuredClone(data.get(key))
      }
      return result
    },
    async set(values) {
      this.sets += 1
      for (const [key, value] of Object.entries(values)) data.set(key, structuredClone(value))
    },
    snapshot() {
      return structuredClone(Object.fromEntries(data))
    }
  }
}

function openStore(storage = memoryStorage()) {
  return {
    storage,
    store: createNearAccessKeyStore(storage, operation => operation())
  }
}

describe('NEAR full-access key records', () => {
  it('keeps one ed25519 or ML-DSA record for an account and chain', () => {
    assert.deepEqual(ed25519Record(), {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: 'near:mainnet',
      nearAccountId: 'alice.near',
      scheme: 'ed25519',
      publicKey: ED25519_A,
      signer: { kind: 'account' }
    })
    assert.equal(Object.hasOwn(ed25519Record(), 'publicKeyHash'), false)
    assert.equal(Object.hasOwn(ed25519Record(), 'addedAt'), false)
    assert.deepEqual(mlDsaRecord({ addedAt: 15 }).signer, {
      kind: 'wallet-seed',
      accountIndex: 0
    })
    assert.equal(mlDsaRecord({ addedAt: 15 }).addedAt, 15)
    assert.equal(mlDsaRecord().publicKeyHash, ML_DSA_HASH)
  })

  it('parses later signer kinds and rejects a kind that disagrees with the scheme', () => {
    const hardware = {
      kind: 'hardware',
      vendor: 'ledger',
      derivationPath: "m/44'/397'/0'"
    }
    assert.deepEqual(ed25519Record({ signer: hardware }).signer, hardware)
    assert.deepEqual(
      mlDsaRecord({
        signer: { kind: 'mnemonic-vault', recordId: 'vault-ml', wordCount: 24 }
      }).signer,
      { kind: 'mnemonic-vault', recordId: 'vault-ml', wordCount: 24 }
    )
    assert.throws(
      () => ed25519Record({ signer: { kind: 'wallet-seed', accountIndex: 0 } }),
      /ML-DSA-65/
    )
    assert.throws(
      () =>
        mlDsaRecord({
          signer: { kind: 'hardware', vendor: 'keystone', derivationPath: "m/44'/397'/0'" }
        }),
      /ed25519/
    )
    assert.throws(
      () =>
        ed25519Record({
          signer: { kind: 'mnemonic-vault', recordId: 'vault-a', wordCount: 24 }
        }),
      /mnemonic length/
    )
    assert.throws(
      () =>
        mlDsaRecord({
          signer: { kind: 'mnemonic-vault', recordId: 'vault-ml', wordCount: 12 }
        }),
      /mnemonic length/
    )
  })

  it('rejects a public key or hash that disagrees with the scheme', () => {
    assert.throws(() => ed25519Record({ publicKey: ML_DSA_PUBLIC_KEY }), /ed25519:/)
    assert.throws(() => ed25519Record({ publicKeyHash: ML_DSA_HASH }), /publicKeyHash/)
    assert.throws(() => ed25519Record({ publicKeyHash: null }), /publicKeyHash/)
    assert.throws(() => mlDsaRecord({ publicKey: ED25519_A }), /ml-dsa-65:/)
    assert.throws(() => mlDsaRecord({ publicKeyHash: undefined }), /publicKeyHash is required/)
    assert.throws(() => ed25519Record({ publicKey: 'ed25519:not-a-key' }))
    assert.throws(() => mlDsaRecord({ publicKey: 'ml-dsa-65:not-a-key' }))
    assert.throws(() => mlDsaRecord({ publicKeyHash: 'ml-dsa-65-hash:not-a-hash' }))
    assert.throws(() => ed25519Record({ addedAt: 0 }), /addedAt/)
  })

  it('rejects a recovery phrase and any field outside the record', () => {
    assert.throws(() => ed25519Record({ mnemonic: PHRASE }), /invalid fields/)
    assert.throws(() => ed25519Record({ id: 'key-a', label: 'Phrase' }), /invalid fields/)
  })
})

describe('NEAR full-access key store', () => {
  it('stores one record per account and chain and replaces that record', async () => {
    const { storage, store } = openStore()
    const scope = {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: 'near:mainnet' as const
    }
    await store.save(ed25519Record())
    await store.save(mlDsaRecord({ addedAt: 20 }))
    await store.save(
      ed25519Record({
        chainId: 'near:testnet',
        nearAccountId: 'alice.testnet',
        publicKey: ED25519_B
      })
    )

    assert.deepEqual(await store.read(scope), mlDsaRecord({ addedAt: 20 }))
    assert.equal((await store.read({ ...scope, chainId: 'near:testnet' }))?.publicKey, ED25519_B)
    const snapshot = storage.snapshot() as {
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: { version: number; records: unknown[] }
    }
    assert.deepEqual(Object.keys(snapshot), [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY])
    assert.equal(snapshot[NEAR_FULL_ACCESS_KEYS_STORAGE_KEY].version, 1)
    assert.equal(snapshot[NEAR_FULL_ACCESS_KEYS_STORAGE_KEY].records.length, 2)
    assert.equal(JSON.stringify(snapshot).includes(PHRASE), false)
    assert.equal(JSON.stringify(snapshot).includes('primaries'), false)
  })

  it('does not store mnemonic-vault or hardware signers', async () => {
    const { storage, store } = openStore()
    await assert.rejects(() =>
      store.save(
        ed25519Record({
          signer: { kind: 'mnemonic-vault', recordId: 'vault-a', wordCount: 12 }
        })
      )
    )
    await assert.rejects(() =>
      store.save(
        ed25519Record({
          signer: {
            kind: 'hardware',
            vendor: 'ledger',
            derivationPath: "m/44'/397'/0'"
          }
        })
      )
    )
    assert.deepEqual(storage.snapshot(), {})
    assert.equal(storage.sets, 0)
  })

  it('writes inside the caller lock and skips a second delete', async () => {
    let inside = false
    let wroteInsideLock = false
    const storage = memoryStorage()
    const observed: NearAccessKeyStoragePort = {
      get: keys => storage.get(keys),
      set: async values => {
        wroteInsideLock = inside
        await storage.set(values)
      }
    }
    const store = createNearAccessKeyStore(observed, async operation => {
      inside = true
      try {
        return await operation()
      } finally {
        inside = false
      }
    })
    await store.save(ed25519Record())
    assert.equal(wroteInsideLock, true)
    const setsAfterSave = storage.sets
    await store.deleteForAccount('wallet-1', 'account-1')
    assert.equal(wroteInsideLock, true)
    assert.equal(storage.sets, setsAfterSave + 1)
    await store.deleteForAccount('wallet-1', 'account-1')
    assert.equal(storage.sets, setsAfterSave + 1)
    assert.equal(
      await store.read({
        walletId: 'wallet-1',
        accountId: 'account-1',
        chainId: 'near:mainnet'
      }),
      null
    )
  })

  it('deletes every chain for the account and leaves another account in place', async () => {
    const { store } = openStore()
    await store.save(ed25519Record())
    await store.save(
      ed25519Record({
        chainId: 'near:testnet',
        nearAccountId: 'alice.testnet',
        publicKey: ED25519_B
      })
    )
    await store.save(
      ed25519Record({
        accountId: 'account-2',
        nearAccountId: 'bob.near',
        publicKey: ED25519_B
      })
    )
    await store.save(
      ed25519Record({
        walletId: 'wallet-2',
        publicKey: ED25519_B
      })
    )

    await store.deleteForAccount('wallet-1', 'account-1')
    assert.equal(
      await store.read({
        walletId: 'wallet-1',
        accountId: 'account-1',
        chainId: 'near:mainnet'
      }),
      null
    )
    assert.equal(
      await store.read({
        walletId: 'wallet-1',
        accountId: 'account-1',
        chainId: 'near:testnet'
      }),
      null
    )
    assert.equal(
      (
        await store.read({
          walletId: 'wallet-1',
          accountId: 'account-2',
          chainId: 'near:mainnet'
        })
      )?.nearAccountId,
      'bob.near'
    )
    assert.equal(
      (
        await store.read({
          walletId: 'wallet-2',
          accountId: 'account-1',
          chainId: 'near:mainnet'
        })
      )?.walletId,
      'wallet-2'
    )
  })

  it('rejects an old catalog, an ambiguous scope, and a full catalog', async () => {
    const { storage, store } = openStore()
    const saved = ed25519Record({ addedAt: 15 })
    await storage.set({
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
        version: 1,
        records: [saved],
        primaries: []
      }
    })
    await assert.rejects(() =>
      store.read({ walletId: 'wallet-1', accountId: 'account-1', chainId: 'near:mainnet' })
    )

    await storage.set({
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
        version: 1,
        records: [saved, saved]
      }
    })
    await assert.rejects(
      () => store.read({ walletId: 'wallet-1', accountId: 'account-1', chainId: 'near:mainnet' }),
      /ambiguous/
    )
    await store.deleteForAccount('wallet-1', 'account-1')
    assert.equal(
      await store.read({ walletId: 'wallet-1', accountId: 'account-1', chainId: 'near:mainnet' }),
      null
    )

    for (let index = 1; index <= 256; index += 1) {
      await store.save(ed25519Record({ accountId: `account-${index}` }))
    }
    await assert.rejects(
      () => store.save(ed25519Record({ accountId: 'account-257' })),
      /catalog is full/
    )
    assert.equal(JSON.stringify(storage.snapshot()).includes('account-257'), false)
  })
})
