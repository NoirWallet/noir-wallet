import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  buildNearAddFullAccessKeyAction,
  buildNearDeleteKeyAction,
  createNearAccessKeyStore,
  mergeNearAccessKeyViews,
  NearAccessKeyActionError,
  NEAR_FULL_ACCESS_KEYS_STORAGE_KEY,
  nearAddKeyOptions,
  nearSecurityStatus,
  parseNearAccessKeyRecord,
  type NearAccessKeyRecord,
  type NearAccessKeyStoragePort,
  type NearAccessKeyView,
  type NearAddKeyOptionsInput
} from '../../../../src/core/chains/near/access-keys/index.ts'
import {
  encodeNearBase58,
  nearImplicitAccountIdFromPublicKey
} from '../../../../src/core/chains/near/identifiers.ts'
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
    assert.deepEqual(
      ed25519Record({
        signer: { kind: 'attached-key', attachmentId: 'slot-ed', origin: 'imported' }
      }).signer,
      { kind: 'attached-key', attachmentId: 'slot-ed', origin: 'imported' }
    )
    assert.deepEqual(
      mlDsaRecord({
        signer: { kind: 'attached-key', attachmentId: 'slot-ml', origin: 'generated' }
      }).signer,
      { kind: 'attached-key', attachmentId: 'slot-ml', origin: 'generated' }
    )
    assert.equal(
      ed25519Record({
        signer: { kind: 'attached-key', attachmentId: 'x'.repeat(128), origin: 'generated' }
      }).signer.kind,
      'attached-key'
    )
    assert.throws(
      () =>
        ed25519Record({
          signer: { kind: 'attached-key', attachmentId: ' slot', origin: 'generated' }
        }),
      /bounded/
    )
    assert.throws(
      () =>
        ed25519Record({
          signer: { kind: 'attached-key', attachmentId: '', origin: 'generated' }
        }),
      /bounded/
    )
    assert.throws(
      () =>
        ed25519Record({
          signer: { kind: 'attached-key', attachmentId: 'x'.repeat(129), origin: 'generated' }
        }),
      /bounded/
    )
    assert.throws(
      () =>
        mlDsaRecord({
          signer: { kind: 'attached-key', attachmentId: 'slot-ml', origin: 'copied' }
        }),
      /origin/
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

  it('stores an attached or ledger key and rejects mnemonic-vault or keystone signers', async () => {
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
            vendor: 'keystone',
            derivationPath: "m/44'/397'/0'/0'/0'"
          }
        })
      )
    )
    assert.deepEqual(storage.snapshot(), {})
    assert.equal(storage.sets, 0)
    await store.save(
      ed25519Record({
        signer: { kind: 'attached-key', attachmentId: 'slot-ed', origin: 'imported' }
      })
    )
    await store.save(
      mlDsaRecord({
        signer: { kind: 'attached-key', attachmentId: 'slot-ml', origin: 'generated' }
      })
    )
    await store.save(
      ed25519Record({
        publicKey: ED25519_B,
        signer: {
          kind: 'hardware',
          vendor: 'ledger',
          derivationPath: "m/44'/397'/0'/0'/0'"
        }
      })
    )
    assert.deepEqual(
      (await store.read(SCOPE)).map(record => record.signer),
      [
        { kind: 'attached-key', attachmentId: 'slot-ed', origin: 'imported' },
        { kind: 'attached-key', attachmentId: 'slot-ml', origin: 'generated' },
        { kind: 'hardware', vendor: 'ledger', derivationPath: "m/44'/397'/0'/0'/0'" }
      ]
    )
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

function filledKey(prefix: string, byteLength: number, fill: number): string {
  return `${prefix}${encodeNearBase58(new Uint8Array(byteLength).fill(fill))}`
}

function ed25519Filled(fill: number): string {
  return filledKey('ed25519:', 32, fill)
}

function mlDsaFilled(fill: number): string {
  return filledKey('ml-dsa-65:', 1952, fill)
}

const SECP256K1_KEY = filledKey('secp256k1:', 64, 4)
const ML_DSA_OTHER = mlDsaFilled(2)
const ML_DSA_OTHER_HASH = mlDsaPublicKeyHash(ML_DSA_OTHER)

function chainKey(publicKey: string, permission: 'full-access' | 'function-call' = 'full-access') {
  return { publicKey, permission }
}

function listedViews(input: {
  readonly records?: readonly NearAccessKeyRecord[]
  readonly chainKeys?: readonly { publicKey: string; permission: 'full-access' | 'function-call' }[]
  readonly primaryPublicKey?: string | null
  readonly management?: 'software' | 'hardware' | 'pea'
  readonly walletKind?: 'mnemonic-24' | 'mnemonic-12' | 'private-key' | 'hardware' | 'pea'
  readonly vaultPublicKey?: string | null
}): readonly NearAccessKeyView[] {
  return mergeNearAccessKeyViews({
    scope: SCOPE,
    records: input.records ?? [],
    chainKeys: input.chainKeys ?? [],
    primaryPublicKey: input.primaryPublicKey ?? null,
    management: input.management ?? 'software',
    walletKind: input.walletKind ?? 'mnemonic-24',
    vaultPublicKey: input.vaultPublicKey ?? null
  })
}

function findView(views: readonly NearAccessKeyView[], publicKey: string): NearAccessKeyView {
  const found = views.find(view => view.publicKey === publicKey)
  assert.ok(found)
  return found
}

function actionError(code: 'hash-only-public-key' | 'invalid-public-key') {
  return (error: unknown): boolean => {
    assert.equal(error instanceof NearAccessKeyActionError, true)
    if (!(error instanceof NearAccessKeyActionError)) return false
    assert.equal(error.code, code)
    assert.equal(error.message.includes('ed25519:'), false)
    assert.equal(error.message.includes('ml-dsa-65'), false)
    assert.equal(error.message.includes('secp256k1:'), false)
    return true
  }
}

describe('NEAR access key views', () => {
  it('matches a chain hash to the local ML-DSA key and shows the full public key', () => {
    const views = listedViews({
      records: [mlDsaRecord()],
      chainKeys: [chainKey(ML_DSA_HASH), chainKey(ML_DSA_OTHER_HASH)],
      primaryPublicKey: ML_DSA_PUBLIC_KEY
    })

    assert.deepEqual(
      views.map(view => view.publicKey),
      [ML_DSA_PUBLIC_KEY, ML_DSA_OTHER_HASH]
    )
    const matched = findView(views, ML_DSA_PUBLIC_KEY)
    assert.equal(matched.scheme, 'ml-dsa-65')
    assert.equal(matched.presence, 'on-chain')
    assert.equal(matched.permission, 'full-access')
    assert.equal(matched.primary, true)
    assert.equal(matched.localRecord?.publicKeyHash, ML_DSA_HASH)
    const hashOnly = findView(views, ML_DSA_OTHER_HASH)
    assert.equal(hashOnly.presence, 'not-on-device')
    assert.equal(hashOnly.localRecord, null)
    assert.deepEqual(hashOnly.actions, ['revoke'])
    assert.deepEqual(hashOnly.revoke, { allowed: true })
  })

  it('allows revoking a hash-only key when another signable key remains', () => {
    const hashOnly = findView(
      listedViews({
        records: [ed25519Record()],
        chainKeys: [chainKey(ML_DSA_OTHER_HASH), chainKey(ED25519_A)],
        primaryPublicKey: ED25519_A
      }),
      ML_DSA_OTHER_HASH
    )
    assert.equal(hashOnly.primary, false)
    assert.deepEqual(hashOnly.actions, ['revoke'])
    assert.deepEqual(hashOnly.revoke, { allowed: true })
  })

  it('refuses to revoke the primary and allows another signable full-access key', () => {
    const views = listedViews({
      records: [ed25519Record(), ed25519Record({ publicKey: ED25519_B })],
      chainKeys: [chainKey(ED25519_A), chainKey(ED25519_B)],
      primaryPublicKey: ED25519_A
    })
    const primary = findView(views, ED25519_A)
    const other = findView(views, ED25519_B)
    assert.deepEqual(primary.actions, ['export'])
    assert.deepEqual(primary.revoke, { allowed: false, reason: 'primary' })
    assert.deepEqual(other.actions, ['set-primary', 'export', 'revoke'])
    assert.deepEqual(other.revoke, { allowed: true })
  })

  it('refuses to revoke the imported parent key of a private-key wallet', () => {
    const views = listedViews({
      records: [
        ed25519Record(),
        ed25519Record({
          publicKey: ED25519_B,
          signer: { kind: 'attached-key', attachmentId: 'att-1', origin: 'generated' }
        })
      ],
      chainKeys: [chainKey(ED25519_A), chainKey(ED25519_B)],
      primaryPublicKey: ED25519_B,
      walletKind: 'private-key',
      vaultPublicKey: ED25519_A
    })
    const imported = findView(views, ED25519_A)
    const attached = findView(views, ED25519_B)
    assert.equal(imported.primary, false)
    assert.deepEqual(imported.revoke, { allowed: false, reason: 'imported-key' })
    assert.deepEqual(imported.actions, ['set-primary', 'export'])
    assert.deepEqual(attached.revoke, { allowed: false, reason: 'primary' })
  })

  it('still lets a private-key wallet revoke a later attached key', () => {
    const views = listedViews({
      records: [
        ed25519Record(),
        ed25519Record({
          publicKey: ED25519_B,
          signer: { kind: 'attached-key', attachmentId: 'att-1', origin: 'generated' }
        })
      ],
      chainKeys: [chainKey(ED25519_A), chainKey(ED25519_B)],
      primaryPublicKey: ED25519_A,
      walletKind: 'private-key',
      vaultPublicKey: ED25519_A
    })
    const attached = findView(views, ED25519_B)
    assert.deepEqual(attached.actions, ['set-primary', 'export', 'revoke'])
    assert.deepEqual(attached.revoke, { allowed: true })
  })

  it('refuses to revoke a private-key vault key that has no local record', () => {
    const imported = findView(
      listedViews({
        records: [
          ed25519Record({
            publicKey: ED25519_B,
            signer: { kind: 'attached-key', attachmentId: 'att-1', origin: 'generated' }
          })
        ],
        chainKeys: [chainKey(ED25519_A), chainKey(ED25519_B)],
        primaryPublicKey: ED25519_B,
        walletKind: 'private-key',
        vaultPublicKey: ED25519_A
      }),
      ED25519_A
    )
    assert.equal(imported.presence, 'not-on-device')
    assert.deepEqual(imported.revoke, { allowed: false, reason: 'imported-key' })
    assert.equal(imported.actions.includes('revoke'), false)
  })

  it('refuses to revoke the last full-access key this wallet can sign', () => {
    const onlySignable = findView(
      listedViews({
        records: [ed25519Record()],
        chainKeys: [chainKey(ED25519_A), chainKey(ED25519_B)],
        primaryPublicKey: ED25519_B
      }),
      ED25519_A
    )
    assert.equal(onlySignable.primary, false)
    assert.equal(onlySignable.presence, 'on-chain')
    assert.deepEqual(onlySignable.revoke, {
      allowed: false,
      reason: 'no-remaining-signable-key'
    })
    assert.deepEqual(onlySignable.actions, ['set-primary', 'export'])
  })

  it('lists a function-call key with no actions and ignores it for security status', () => {
    const functionCall = ed25519Filled(7)
    const views = listedViews({
      records: [ed25519Record({ publicKey: functionCall })],
      chainKeys: [chainKey(functionCall, 'function-call'), chainKey(ML_DSA_HASH, 'function-call')]
    })
    assert.deepEqual(
      views.map(view => view.permission),
      ['function-call', 'function-call']
    )
    for (const view of views) {
      assert.deepEqual(view.actions, [])
      assert.deepEqual(view.revoke, { allowed: false, reason: 'function-call' })
    }
    assert.equal(
      nearSecurityStatus([
        chainKey(functionCall, 'function-call'),
        chainKey(ML_DSA_HASH, 'function-call'),
        chainKey(ED25519_A)
      ]),
      'classical'
    )
    assert.equal(
      nearSecurityStatus([chainKey(ML_DSA_HASH), chainKey(ED25519_A, 'function-call')]),
      'post-quantum-protected'
    )
  })

  it('reports classical, quantum-ready, and post-quantum-protected from on-chain full access', () => {
    assert.equal(nearSecurityStatus([]), 'classical')
    assert.equal(nearSecurityStatus([chainKey(ED25519_A)]), 'classical')
    assert.equal(nearSecurityStatus([chainKey(SECP256K1_KEY)]), 'classical')
    assert.equal(nearSecurityStatus([chainKey(ML_DSA_HASH), chainKey(ED25519_A)]), 'quantum-ready')
    assert.equal(
      nearSecurityStatus([chainKey(ML_DSA_PUBLIC_KEY), chainKey(SECP256K1_KEY)]),
      'quantum-ready'
    )
    assert.equal(nearSecurityStatus([chainKey(ML_DSA_HASH)]), 'post-quantum-protected')
    assert.equal(nearSecurityStatus([chainKey(ML_DSA_PUBLIC_KEY)]), 'post-quantum-protected')
  })

  it('shows a named account implicit ed25519 record as not added', () => {
    const implicit = nearImplicitAccountIdFromPublicKey(ED25519_A)
    const otherAccountKey = ed25519Filled(6)
    const views = listedViews({
      records: [
        ed25519Record({ nearAccountId: implicit }),
        mlDsaRecord({ addedAt: 10 }),
        ed25519Record({
          accountId: 'account-2',
          nearAccountId: implicit,
          publicKey: otherAccountKey
        })
      ],
      chainKeys: [chainKey(ML_DSA_HASH)],
      primaryPublicKey: ML_DSA_PUBLIC_KEY
    })

    assert.deepEqual(
      views.map(view => view.publicKey),
      [ML_DSA_PUBLIC_KEY, ED25519_A]
    )
    const notAdded = findView(views, ED25519_A)
    assert.equal(notAdded.presence, 'not-added')
    assert.equal(notAdded.primary, false)
    assert.equal(notAdded.localRecord?.nearAccountId, implicit)
    assert.deepEqual(notAdded.actions, ['set-primary', 'export'])
    assert.deepEqual(notAdded.revoke, { allowed: false, reason: 'not-on-chain' })
    assert.equal(nearSecurityStatus([chainKey(ML_DSA_HASH)]), 'post-quantum-protected')
  })

  it('offers set-primary and export only for keys this wallet can sign', () => {
    const attached = ed25519Filled(2)
    const vault = ed25519Filled(3)
    const keystone = ed25519Filled(4)
    const ledger = ed25519Filled(5)
    const absent = ed25519Filled(6)
    const views = listedViews({
      records: [
        ed25519Record(),
        ed25519Record({
          publicKey: attached,
          signer: { kind: 'attached-key', attachmentId: 'slot-ed', origin: 'generated' }
        }),
        ed25519Record({
          publicKey: vault,
          signer: { kind: 'mnemonic-vault', recordId: 'vault-a', wordCount: 12 }
        }),
        ed25519Record({
          publicKey: keystone,
          signer: { kind: 'hardware', vendor: 'keystone', derivationPath: "m/44'/397'/0'" }
        }),
        ed25519Record({
          publicKey: ledger,
          signer: { kind: 'hardware', vendor: 'ledger', derivationPath: "m/44'/397'/0'" }
        }),
        mlDsaRecord()
      ],
      chainKeys: [
        chainKey(ED25519_A),
        chainKey(attached),
        chainKey(vault),
        chainKey(keystone),
        chainKey(ledger),
        chainKey(absent),
        chainKey(ML_DSA_HASH),
        chainKey(SECP256K1_KEY)
      ],
      primaryPublicKey: ED25519_A
    })

    assert.deepEqual(findView(views, attached).actions, ['set-primary', 'export', 'revoke'])
    assert.deepEqual(findView(views, ML_DSA_PUBLIC_KEY).actions, [
      'set-primary',
      'export',
      'revoke'
    ])
    assert.deepEqual(findView(views, vault).actions, ['revoke'])
    assert.deepEqual(findView(views, keystone).actions, ['revoke'])
    assert.deepEqual(findView(views, ledger).revoke, { allowed: true })
    assert.deepEqual(findView(views, ledger).actions, ['revoke'])
    assert.deepEqual(findView(views, absent).actions, ['revoke'])
    assert.deepEqual(findView(views, absent).signer, null)
    assert.equal(findView(views, absent).presence, 'not-on-device')
    assert.deepEqual(findView(views, SECP256K1_KEY).revoke, {
      allowed: false,
      reason: 'unsupported-key'
    })
    assert.deepEqual(findView(views, SECP256K1_KEY).actions, [])
    assert.equal(findView(views, SECP256K1_KEY).scheme, 'secp256k1')

    const ledgerWallet = listedViews({
      records: [ed25519Record(), ed25519Record({ publicKey: ED25519_B })],
      chainKeys: [chainKey(ED25519_A), chainKey(ED25519_B)],
      primaryPublicKey: ED25519_A,
      management: 'hardware'
    })
    assert.deepEqual(findView(ledgerWallet, ED25519_B).actions, ['set-primary', 'export'])
    assert.deepEqual(findView(ledgerWallet, ED25519_B).revoke, {
      allowed: false,
      reason: 'hardware'
    })
    const peaWallet = listedViews({
      records: [ed25519Record(), ed25519Record({ publicKey: ED25519_B })],
      chainKeys: [chainKey(ED25519_A), chainKey(ED25519_B)],
      primaryPublicKey: ED25519_A,
      management: 'pea'
    })
    assert.deepEqual(findView(peaWallet, ED25519_B).actions, ['set-primary', 'export'])
    assert.deepEqual(findView(peaWallet, ED25519_B).revoke, { allowed: false, reason: 'pea' })
  })
})

describe('NEAR add key options', () => {
  const open: NearAddKeyOptionsInput = {
    walletKind: 'mnemonic-24',
    accountIndex: 3,
    accountOnChain: true,
    balanceSufficient: true,
    hasOnChainEd25519FullAccess: false,
    hasLocalNotAddedEd25519: false
  }
  const mlNew = { scheme: 'ml-dsa-65', source: 'new-mnemonic' }
  const edNew = { scheme: 'ed25519', source: 'new-mnemonic' }
  const freshMnemonic = { available: true, options: [mlNew, edNew] }

  it('offers a new mnemonic for both schemes on every ready wallet', () => {
    const cases: ReadonlyArray<readonly [string, NearAddKeyOptionsInput, unknown]> = [
      ['mnemonic-24', open, freshMnemonic],
      [
        'ledger',
        { ...open, walletKind: 'hardware', accountOnChain: false, balanceSufficient: false },
        freshMnemonic
      ],
      [
        'pea',
        { ...open, walletKind: 'pea', accountOnChain: false, balanceSufficient: false },
        { available: false, reason: 'pea', options: [] }
      ],
      [
        'account-not-on-chain',
        { ...open, accountOnChain: false, balanceSufficient: false },
        freshMnemonic
      ],
      ['insufficient-balance', { ...open, balanceSufficient: false }, freshMnemonic],
      [
        'local not-added ed25519 still offers ed25519',
        { ...open, hasLocalNotAddedEd25519: true },
        freshMnemonic
      ],
      ['mnemonic-12', { ...open, walletKind: 'mnemonic-12' }, freshMnemonic],
      [
        'private-key',
        { ...open, walletKind: 'private-key', hasLocalNotAddedEd25519: true },
        freshMnemonic
      ]
    ]
    for (const [name, input, expected] of cases) {
      assert.deepEqual(nearAddKeyOptions(input), expected, name)
    }
  })
})

describe('NEAR access key actions', () => {
  it('builds add and delete actions for a full ed25519 or ML-DSA key', () => {
    assert.deepEqual(buildNearAddFullAccessKeyAction(ED25519_A), {
      type: 'addKey',
      publicKey: ED25519_A,
      nonce: '0',
      permission: { type: 'fullAccess' }
    })
    assert.deepEqual(buildNearDeleteKeyAction(ML_DSA_PUBLIC_KEY), {
      type: 'deleteKey',
      publicKey: ML_DSA_PUBLIC_KEY
    })
    assert.deepEqual(buildNearAddFullAccessKeyAction(ML_DSA_OTHER), {
      type: 'addKey',
      publicKey: ML_DSA_OTHER,
      nonce: '0',
      permission: { type: 'fullAccess' }
    })
  })

  it('rejects a hash-only key and any key that is not full ed25519 or ML-DSA', () => {
    assert.throws(
      () => buildNearAddFullAccessKeyAction(ML_DSA_HASH),
      actionError('hash-only-public-key')
    )
    assert.throws(
      () => buildNearDeleteKeyAction(ML_DSA_OTHER_HASH),
      actionError('hash-only-public-key')
    )
    assert.throws(() => buildNearDeleteKeyAction(SECP256K1_KEY), actionError('invalid-public-key'))
    assert.throws(
      () => buildNearAddFullAccessKeyAction('ed25519:not-a-key'),
      actionError('invalid-public-key')
    )
    assert.throws(
      () => buildNearDeleteKeyAction('ml-dsa-65-hash:not-a-hash'),
      actionError('hash-only-public-key')
    )
  })
})
