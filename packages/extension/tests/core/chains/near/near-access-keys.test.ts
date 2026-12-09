import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  createNearAccessKeyStore,
  NEAR_FULL_ACCESS_KEYS_STORAGE_KEY,
  parseNearAccessKeyRecord,
  type NearAccessKeyRecord,
  type NearAccessKeyStoragePort
} from '../../../../src/core/chains/near/access-keys/index.ts'
import { parseNearAnyPublicKey } from '../../../../src/core/chains/near/keys/public-key.ts'

const ED25519_A = `ed25519:${'1'.repeat(32)}`
const ED25519_B = 'ed25519:3StNUx6QwKCgDxygKPgFXhuaz5TVpy3t3WFg6Q9h7j2D'
const ML_DSA_PUBLIC_KEY = `ml-dsa-65:${'1'.repeat(1952)}`
const ML_DSA_HASH = mlDsaPublicKeyHash(ML_DSA_PUBLIC_KEY)
const SCOPE = {
  walletId: 'wallet-1',
  accountId: 'account-1',
  chainId: 'near:mainnet' as const
}

function mlDsaPublicKeyHash(publicKey: string): string {
  const parsed = parseNearAnyPublicKey(publicKey)
  if (parsed.scheme !== 'ml-dsa-65') throw new Error('ML-DSA fixture must be ml-dsa-65')
  return parsed.publicKeyHash
}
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
  it('parses an ed25519 record or an ML-DSA record', () => {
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
    assert.throws(() => ed25519Record({ publicKey: ML_DSA_PUBLIC_KEY }), /ed25519/)
    assert.throws(() => ed25519Record({ publicKeyHash: ML_DSA_HASH }), /publicKeyHash/)
    assert.throws(() => ed25519Record({ publicKeyHash: null }), /publicKeyHash/)
    assert.throws(() => mlDsaRecord({ publicKey: ED25519_A }), /ml-dsa-65:/)
    assert.throws(() => mlDsaRecord({ publicKeyHash: undefined }), /publicKeyHash is required/)
    assert.throws(
      () => mlDsaRecord({ publicKeyHash: `ml-dsa-65-hash:${'1'.repeat(32)}` }),
      /does not match/
    )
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
  it('keeps both schemes for one account and resolves the primary', async () => {
    const { storage, store } = openStore()
    await assert.rejects(
      () => store.setPrimary(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, ED25519_A),
      /does not match a record/
    )
    assert.equal(storage.sets, 0)
    await store.save(ed25519Record())
    await store.save(mlDsaRecord({ addedAt: 20 }))
    await store.save(mlDsaRecord({ addedAt: 21 }))
    await store.save(
      ed25519Record({
        chainId: 'near:testnet',
        nearAccountId: 'alice.testnet',
        publicKey: ED25519_B
      })
    )

    const records = await store.read(SCOPE)
    assert.equal(records.length, 2)
    assert.equal(records.find(record => record.scheme === 'ed25519')?.publicKey, ED25519_A)
    assert.equal(records.find(record => record.scheme === 'ml-dsa-65')?.addedAt, 21)
    assert.equal(
      (await store.read({ ...SCOPE, chainId: 'near:testnet' })).find(
        record => record.scheme === 'ed25519'
      )?.publicKey,
      ED25519_B
    )
    const setsBeforePrimary = storage.sets
    await store.setPrimary(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, ML_DSA_PUBLIC_KEY)
    await store.setPrimary(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, ML_DSA_PUBLIC_KEY)
    assert.equal(storage.sets, setsBeforePrimary + 1)
    assert.deepEqual(await store.resolveSigner(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId), {
      scheme: 'ml-dsa-65',
      signer: { kind: 'wallet-seed', accountIndex: 0 },
      publicKey: ML_DSA_PUBLIC_KEY
    })
    assert.deepEqual((await store.read(SCOPE)).map(record => record.scheme).sort(), [
      'ed25519',
      'ml-dsa-65'
    ])
    const snapshot = storage.snapshot() as {
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
        version: number
        records: unknown[]
        primaries: Array<{ publicKey: string }>
      }
    }
    const document = snapshot[NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]
    assert.deepEqual(Object.keys(snapshot), [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY])
    assert.equal(document.version, 1)
    assert.equal(document.records.length, 3)
    assert.deepEqual(
      document.primaries.map(primary => primary.publicKey),
      [ML_DSA_PUBLIC_KEY]
    )
    assert.equal(JSON.stringify(snapshot).includes(PHRASE), false)
  })

  it('deletes one public key and clears the primary only for that key', async () => {
    const { storage, store } = openStore()
    await store.save(ed25519Record())
    await store.save(mlDsaRecord())
    await store.setPrimary(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, ML_DSA_PUBLIC_KEY)
    await store.deleteRecord(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, ED25519_A)
    assert.deepEqual(
      (await store.read(SCOPE)).map(record => record.scheme),
      ['ml-dsa-65']
    )
    assert.equal(
      (await store.resolveSigner(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId)).publicKey,
      ML_DSA_PUBLIC_KEY
    )

    await store.save(ed25519Record())
    const setsAfterRestore = storage.sets
    await store.deleteRecord(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, ML_DSA_PUBLIC_KEY)
    await store.deleteRecord(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, ML_DSA_PUBLIC_KEY)
    assert.equal(storage.sets, setsAfterRestore + 1)
    assert.deepEqual(
      (await store.read(SCOPE)).map(record => record.publicKey),
      [ED25519_A]
    )
    assert.deepEqual(
      await store.resolveSigner(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, {
        kind: 'software',
        ed25519PublicKey: ED25519_B
      }),
      { scheme: 'ed25519', signer: { kind: 'account' }, publicKey: ED25519_B }
    )
    await store.setPrimary(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId, ED25519_A)
    assert.deepEqual(await store.resolveSigner(SCOPE.walletId, SCOPE.accountId, SCOPE.chainId), {
      scheme: 'ed25519',
      signer: { kind: 'account' },
      publicKey: ED25519_A
    })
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
    await store.setPrimary('wallet-1', 'account-1', 'near:mainnet', ED25519_A)
    assert.equal(wroteInsideLock, true)
    const setsAfterPrimary = storage.sets
    await store.deleteForAccount('wallet-1', 'account-1')
    assert.equal(wroteInsideLock, true)
    assert.equal(storage.sets, setsAfterPrimary + 1)
    await store.deleteForAccount('wallet-1', 'account-1')
    assert.equal(storage.sets, setsAfterPrimary + 1)
    assert.deepEqual(await store.read(SCOPE), [])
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
    assert.deepEqual(await store.read(SCOPE), [])
    assert.deepEqual(await store.read({ ...SCOPE, chainId: 'near:testnet' }), [])
    assert.equal(
      (
        await store.read({
          walletId: 'wallet-1',
          accountId: 'account-2',
          chainId: 'near:mainnet'
        })
      )[0]?.nearAccountId,
      'bob.near'
    )
    assert.equal(
      (
        await store.read({
          walletId: 'wallet-2',
          accountId: 'account-1',
          chainId: 'near:mainnet'
        })
      )[0]?.walletId,
      'wallet-2'
    )
  })

  it('rejects an old catalog, an ambiguous record, and a full catalog', async () => {
    const { storage, store } = openStore()
    const saved = ed25519Record({ addedAt: 15 })
    await storage.set({
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
        version: 1,
        records: [saved]
      }
    })
    await assert.rejects(() => store.read(SCOPE))

    await storage.set({
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
        version: 1,
        records: [saved, saved],
        primaries: []
      }
    })
    await assert.rejects(() => store.read(SCOPE), /ambiguous/)
    await store.deleteForAccount('wallet-1', 'account-1')
    assert.deepEqual(await store.read(SCOPE), [])

    await storage.set({
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
        version: 1,
        records: [saved],
        primaries: [
          { ...SCOPE, publicKey: saved.publicKey },
          { ...SCOPE, publicKey: saved.publicKey }
        ]
      }
    })
    await assert.rejects(() => store.read(SCOPE), /ambiguous/)

    await storage.set({
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
        version: 1,
        records: [saved],
        primaries: [{ ...SCOPE, publicKey: ED25519_B }]
      }
    })
    await assert.rejects(() => store.read(SCOPE), /does not match a record/)

    await storage.set({
      [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
        version: 1,
        records: [saved, mlDsaRecord()],
        primaries: [{ ...SCOPE, publicKey: ML_DSA_PUBLIC_KEY }]
      }
    })
    assert.deepEqual((await store.read(SCOPE)).map(record => record.scheme).sort(), [
      'ed25519',
      'ml-dsa-65'
    ])
    await store.deleteForAccount('wallet-1', 'account-1')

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
