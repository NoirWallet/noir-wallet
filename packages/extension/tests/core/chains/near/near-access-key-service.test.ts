import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { base58 } from '@scure/base'

import { createNearAccessKeyDraftStore } from '../../../../src/background/chains/near/near-access-key-drafts.ts'
import { createNearAccessKeyOpStore } from '../../../../src/background/chains/near/near-access-key-ops.ts'
import {
  createNearAccessKeyService,
  NearAccessKeyRequestError,
  type NearAccessKeyAccountContext,
  type NearAccessKeyChainPort,
  type NearAccessKeyCryptoPort,
  type NearAccessKeyService
} from '../../../../src/background/chains/near/near-access-key-service.ts'
import {
  createNearAccessKeyStore,
  type NearAccessKeyRecord,
  type NearAccessKeyStoragePort,
  type NearChainAccessKey
} from '../../../../src/core/chains/near/access-keys/index.ts'
import { resolveNearBlocksMlDsaPublicKey } from '../../../../src/core/chains/near/access-keys/nearblocks-public-key.ts'
import { nearImplicitAccountIdFromPublicKey } from '../../../../src/core/chains/near/identifiers.ts'
import {
  nearEd25519MessageBlocked,
  nearMessageKeyFactsFromRecords
} from '../../../../src/core/chains/near/key-capabilities.ts'
import {
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES,
  mlDsa65PublicKeyHash
} from '../../../../src/core/chains/near/keys/public-key.ts'
import type { NearAccessKeyExecutionInput } from '../../../../src/infrastructure/chains/near/access-keys/executor.ts'
import { MemoryNearAttachedKeySlotStore } from '../../../helpers/memory-near-attached-key-slot-store.ts'
import {
  NEAR_ATTACHED_KEY_SLOT_VERSION,
  nearAttachedKeySlotId
} from '../../../../src/infrastructure/keyring/near-attached-keys/slot.ts'
import {
  isTrustedRuntimeMessageSender,
  parseTrustedExtensionRuntimeMessage
} from '../../../../src/lib/runtime-message-security.ts'

const CHAIN = 'near:testnet' as const
const ACCOUNT = 'alice.near'
const CLOCK = 1_700_000_000_000
const PASSWORD = 'correct-password'
const EXPORT_SECRET = `ed25519:${'3'.repeat(44)}`
const WORDS = Array.from({ length: 24 }, (_, index) => `word${index}word`)
const FRESH_WORDS = Array.from({ length: 24 }, (_, index) => `fresh${index}word`)
const ED25519_KEY = `ed25519:${base58.encode(new Uint8Array(32).fill(7))}`
const OTHER_ED25519_KEY = `ed25519:${base58.encode(new Uint8Array(32).fill(8))}`
const CALL_ONLY_KEY = `ed25519:${base58.encode(new Uint8Array(32).fill(4))}`
const ML_DSA_KEY = `ml-dsa-65:${base58.encode(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(9))}`
const ML_DSA_HASH = mlDsa65PublicKeyHash(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(9))
const OTHER_ML_DSA_KEY = `ml-dsa-65:${base58.encode(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(5))}`
const OTHER_ML_DSA_HASH = mlDsa65PublicKeyHash(
  new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(5)
)
const HASH_ONLY_KEY = mlDsa65PublicKeyHash(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(3))
const HASH_ONLY_PUBLIC_KEY = `ml-dsa-65:${base58.encode(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(3))}`
const IMPLICIT = nearImplicitAccountIdFromPublicKey(ED25519_KEY)
const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'
const VAULT = Object.freeze({
  version: 2 as const,
  kdf: 'argon2id' as const,
  kdfParams: Object.freeze({ memoryKib: 19 * 1024, iterations: 2, parallelism: 1 }),
  cipher: 'xchacha20poly1305' as const,
  salt: '11'.repeat(16),
  nonce: '22'.repeat(24),
  ciphertext: '33'.repeat(64)
})

type ChainMode =
  | 'confirm'
  | 'fail'
  | 'hang'
  | 'restart'
  | 'throw'
  | 'access-key-not-found'
  | 'access-key-not-found-drop-signer'
  | 'rpc-failed'
  | 'signing-failed'

class ChainFake implements NearAccessKeyChainPort {
  keys: NearChainAccessKey[] = [{ publicKey: ML_DSA_KEY, permission: 'full-access' }]
  status: 'ready' | 'missing' | 'unavailable' = 'ready'
  balance = true
  mode: ChainMode = 'confirm'
  calls = 0
  deleted: string[] = []
  executedSigningPublicKeys: string[] = []

  readAccount(): Promise<Awaited<ReturnType<NearAccessKeyChainPort['readAccount']>>> {
    return Promise.resolve(this.snapshot(true))
  }

  readKeys(): Promise<Awaited<ReturnType<NearAccessKeyChainPort['readKeys']>>> {
    return Promise.resolve(this.snapshot(false))
  }

  execute(
    input: NearAccessKeyExecutionInput,
    signal: AbortSignal
  ): Promise<Awaited<ReturnType<NearAccessKeyChainPort['execute']>>> {
    this.calls += 1
    this.executedSigningPublicKeys.push(input.signing.publicKey)
    if (input.operation === 'delete') this.deleted.push(input.targetPublicKey)
    if (this.mode === 'throw') return Promise.reject(new Error('second-broadcast'))
    if (this.mode === 'fail')
      return Promise.resolve({ status: 'failed', code: 'insufficient-balance' })
    if (this.mode === 'rpc-failed') return Promise.resolve({ status: 'failed', code: 'rpc-failed' })
    if (this.mode === 'signing-failed')
      return Promise.resolve({ status: 'failed', code: 'signing-failed' })
    if (this.mode === 'access-key-not-found' || this.mode === 'access-key-not-found-drop-signer') {
      if (this.mode === 'access-key-not-found-drop-signer') {
        this.keys = this.keys.filter(key => key.publicKey !== input.signing.publicKey)
      }
      return Promise.resolve({ status: 'failed', code: 'access-key-not-found' })
    }
    if (this.mode === 'hang') {
      return new Promise(resolve => {
        if (signal.aborted) {
          resolve({ status: 'failed', code: 'cancelled' })
          return
        }
        signal.addEventListener('abort', () => resolve({ status: 'failed', code: 'cancelled' }), {
          once: true
        })
      })
    }
    if (this.mode === 'restart') {
      const publicKey = input.operation === 'add' ? input.target.publicKey : input.targetPublicKey
      this.keys.push({ publicKey, permission: 'full-access' })
      return new Promise(() => undefined)
    }
    return Promise.resolve({ status: 'confirmed' })
  }

  private snapshot(includeBalance: boolean) {
    if (this.status === 'unavailable') return { status: 'unavailable' as const }
    if (this.status === 'missing') return { status: 'missing' as const, keys: [] }
    return {
      status: 'ready' as const,
      ...(includeBalance ? { accountOnChain: true as const, balanceCoversAdd: this.balance } : {}),
      keys: this.keys.slice()
    }
  }
}

class SlotStore extends MemoryNearAttachedKeySlotStore {
  failPuts = 0

  override async put(record: Parameters<MemoryNearAttachedKeySlotStore['put']>[0]): Promise<void> {
    if (this.failPuts > 0) {
      this.failPuts -= 1
      throw new Error('slot-unavailable')
    }
    await super.put(record)
  }
}

function memoryStorage(): NearAccessKeyStoragePort & { snapshot(): unknown } {
  const data = new Map<string, unknown>()
  return {
    async get(keys) {
      const result: Record<string, unknown> = {}
      for (const key of keys) {
        if (data.has(key)) result[key] = structuredClone(data.get(key))
      }
      return result
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) data.set(key, structuredClone(value))
    },
    snapshot() {
      return structuredClone(Object.fromEntries(data))
    }
  }
}

function lock<T>(operation: () => Promise<T>): Promise<T> {
  return operation()
}

function account(patch: Partial<NearAccessKeyAccountContext> = {}): NearAccessKeyAccountContext {
  return {
    network: 'testnet',
    chainId: CHAIN,
    walletId: 'wallet-1',
    accountId: 'account-1',
    keyDomainId: 'wallet-1',
    credentialGenerationId: 'generation-1',
    accountIndex: 0,
    nearAccountId: ACCOUNT,
    walletKind: 'mnemonic-24',
    management: 'software',
    signer: {
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    },
    ...patch
  }
}

function ed25519Record(
  patch: Partial<Extract<NearAccessKeyRecord, { scheme: 'ed25519' }>> = {}
): NearAccessKeyRecord {
  return {
    walletId: 'wallet-1',
    accountId: 'account-1',
    chainId: CHAIN,
    nearAccountId: ACCOUNT,
    scheme: 'ed25519',
    publicKey: ED25519_KEY,
    signer: { kind: 'account' },
    ...patch
  }
}

function open(shared?: {
  storage: ReturnType<typeof memoryStorage>
  chain: ChainFake
  slots: SlotStore
  resolveMlDsaPublicKey?: (input: {
    readonly network: 'mainnet' | 'testnet'
    readonly accountId: string
    readonly publicKeyHash: string
  }) => Promise<string>
}) {
  const storage = shared?.storage ?? memoryStorage()
  const chain = shared?.chain ?? new ChainFake()
  const slots = shared?.slots ?? new SlotStore()
  const clock = { value: CLOCK }
  const keys = createNearAccessKeyStore(storage, lock)
  const ops = createNearAccessKeyOpStore(storage, lock)
  const drafts = createNearAccessKeyDraftStore(() => clock.value)
  const state = { account: account(), missing: false, disabled: false }
  const crypto = {
    exports: 0,
    derived: { publicKey: ML_DSA_KEY, publicKeyHash: ML_DSA_HASH },
    imported: {
      scheme: 'ed25519' as const,
      publicKey: ED25519_KEY,
      vault: VAULT
    },
    verifyPassword: async (input: { password: string }) => {
      if (input.password === 'locked') return 'locked' as const
      return input.password === PASSWORD ? ('ok' as const) : ('incorrect-password' as const)
    },
    readSessionPassword: async () => PASSWORD,
    createAttachedKey: async (input: { scheme: 'ed25519' | 'ml-dsa-65' }) => ({
      words: (input.scheme === 'ml-dsa-65' ? FRESH_WORDS : WORDS).join(' '),
      publicKey: input.scheme === 'ml-dsa-65' ? OTHER_ML_DSA_KEY : ED25519_KEY,
      vault: VAULT
    }),
    derivePublicKey: async () => crypto.derived,
    mnemonicKeys: [] as NearAccessKeyCryptoPort['importMnemonic'] extends (
      input: never
    ) => Promise<infer Result>
      ? Result
      : never,
    importPrivateKey: async () => crypto.imported,
    importMnemonic: async () => crypto.mnemonicKeys,
    exportPrivateKey: async () => {
      crypto.exports += 1
      return EXPORT_SECRET
    },
    readWalletMnemonic: async () => WORDS
  }
  const service = createNearAccessKeyService({
    now: () => clock.value,
    keys,
    ops,
    drafts,
    slots,
    directory: {
      currentNetwork: async () => 'testnet',
      lookup: async input => {
        if (state.missing || input.walletId !== 'wallet-1' || input.accountId !== 'account-1') {
          return { status: 'missing' }
        }
        if (state.disabled) return { status: 'near-disabled' }
        return { status: 'ready', account: state.account }
      }
    },
    chain,
    crypto: crypto as NearAccessKeyCryptoPort,
    ...(shared?.resolveMlDsaPublicKey
      ? { resolveMlDsaPublicKey: shared.resolveMlDsaPublicKey }
      : {})
  })
  return { service, chain, slots, keys, storage, clock, state, crypto, drafts }
}

function nearBlocksBody(url: string, publicKey: string): unknown {
  const origin = 'https://api-testnet.nearblocks.io'
  const tx = 'B'.repeat(44)
  if (url === `${origin}/v3/keys/${encodeURIComponent(HASH_ONLY_KEY)}`) {
    return {
      data: [
        {
          account_id: ACCOUNT,
          public_key: HASH_ONLY_KEY,
          created: { transaction_hash: tx },
          deleted: {}
        }
      ]
    }
  }
  if (url === `${origin}/v3/txns/${tx}`) {
    return {
      data: {
        receiver_account_id: ACCOUNT,
        transaction_hash: tx,
        actions: [{ action: 'ADD_KEY', args: { public_key: publicKey } }]
      }
    }
  }
  throw new Error('unexpected NearBlocks request')
}

async function code(work: Promise<unknown>): Promise<string> {
  try {
    await work
    return ''
  } catch (error) {
    assert.ok(error instanceof NearAccessKeyRequestError)
    assert.equal(JSON.stringify(error).includes(EXPORT_SECRET), false)
    assert.equal(JSON.stringify(error).includes('word0word'), false)
    return error.code
  }
}

async function draft(service: NearAccessKeyService) {
  const created = await service.createDraft({
    walletId: 'wallet-1',
    accountId: 'account-1',
    scheme: 'ed25519'
  })
  assert.equal(created.publicKey, ED25519_KEY)
  return created
}

function answers(created: {
  readonly words: readonly string[]
  readonly confirmIndexes: readonly [number, number]
}) {
  return [
    created.words[created.confirmIndexes[0]],
    created.words[created.confirmIndexes[1]]
  ] as const
}

const DRAFT_SCOPE = {
  network: 'testnet' as const,
  walletId: 'wallet-1',
  accountId: 'account-1'
}

function submitDraft(
  service: NearAccessKeyService,
  created: {
    readonly draftId: string
    readonly words: readonly string[]
    readonly confirmIndexes: readonly [number, number]
  }
) {
  return service.add({
    walletId: 'wallet-1',
    accountId: 'account-1',
    password: PASSWORD,
    source: 'draft',
    draftId: created.draftId,
    answers: answers(created)
  })
}

async function savePrimary(
  keys: ReturnType<typeof createNearAccessKeyStore>,
  record: NearAccessKeyRecord
) {
  await keys.save({ ...record, addedAt: CLOCK })
  await keys.setPrimary(record.walletId, record.accountId, record.chainId, record.publicKey)
}

function readAccountScope(keys: ReturnType<typeof createNearAccessKeyStore>) {
  return keys.readScope({
    walletId: 'wallet-1',
    accountId: 'account-1',
    chainId: CHAIN
  })
}

function mlDsaRecord(
  publicKey: string,
  publicKeyHash: string,
  addedAt?: number
): NearAccessKeyRecord {
  return {
    walletId: 'wallet-1',
    accountId: 'account-1',
    chainId: CHAIN,
    nearAccountId: ACCOUNT,
    scheme: 'ml-dsa-65',
    publicKey,
    publicKeyHash,
    signer: {
      kind: 'attached-key',
      attachmentId: `attached:${publicKeyHash}`,
      origin: 'generated'
    },
    ...(addedAt === undefined ? {} : { addedAt })
  }
}

describe('NEAR access-key background orchestration', () => {
  it('rejects every mutation that fails a background check', async () => {
    const harness = open()
    assert.equal(
      await code(harness.service.list({ walletId: 'missing', accountId: 'account-1' })),
      'account-not-found'
    )
    harness.state.disabled = true
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'wallet-seed'
        })
      ),
      'near-disabled'
    )
    harness.state.disabled = false
    harness.state.account = account({
      walletKind: 'hardware',
      management: 'hardware',
      signer: null
    })
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(listed.addOptions.available, true)
    assert.deepEqual(
      listed.addOptions.available ? listed.addOptions.options.map(option => option.scheme) : [],
      ['ml-dsa-65', 'ed25519']
    )
    assert.equal(
      await code(
        harness.service.revoke({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ML_DSA_KEY,
          password: PASSWORD
        })
      ),
      'hardware'
    )
    harness.state.account = account({ walletKind: 'pea', management: 'pea', signer: null })
    assert.equal(
      await code(
        harness.service.exportKey({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ED25519_KEY,
          password: PASSWORD
        })
      ),
      'pea'
    )

    harness.state.account = account()
    harness.chain.status = 'missing'
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'wallet-seed'
        })
      ),
      'account-not-on-chain'
    )
    harness.chain.status = 'ready'
    harness.chain.balance = false
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'wallet-seed'
        })
      ),
      'insufficient-balance'
    )
    harness.chain.balance = true
    harness.chain.status = 'unavailable'
    assert.equal(
      await code(harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })),
      'rpc-failed'
    )
    harness.chain.status = 'ready'

    harness.state.account = account({ signer: null })
    harness.crypto.derived = { publicKey: OTHER_ML_DSA_KEY, publicKeyHash: OTHER_ML_DSA_HASH }
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'wallet-seed'
        })
      ),
      'source-unavailable'
    )
    harness.state.account = account({ walletKind: 'mnemonic-12' })
    harness.crypto.derived = { publicKey: ML_DSA_KEY, publicKeyHash: ML_DSA_HASH }
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'wallet-seed'
        })
      ),
      'source-unavailable'
    )
    harness.state.account = account()
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'wallet-seed',
          draftId: 'draft:extra'
        })
      ),
      'invalid-message'
    )
    const pendingDraft = await draft(harness.service)
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: 'nope',
          source: 'draft',
          draftId: pendingDraft.draftId,
          answers: answers(pendingDraft)
        })
      ),
      'incorrect-password'
    )
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: 'locked',
          source: 'draft',
          draftId: pendingDraft.draftId,
          answers: answers(pendingDraft)
        })
      ),
      'locked'
    )
    assert.equal(
      await code(
        harness.service.discardDraft({
          walletId: 'wallet-1',
          accountId: 'account-1',
          draftId: 'draft:missing'
        })
      ),
      'draft-not-found'
    )
    assert.equal(
      await code(
        harness.service.exportKey({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ED25519_KEY,
          password: PASSWORD
        })
      ),
      'not-signable'
    )
    assert.equal(
      await code(
        harness.service.revoke({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ED25519_KEY,
          password: PASSWORD
        })
      ),
      'key-not-found'
    )
    assert.equal(
      await code(
        harness.service.importKey({
          walletId: 'wallet-1',
          accountId: 'account-1',
          privateKey: 'not-a-key',
          password: PASSWORD
        })
      ),
      'invalid-private-key'
    )
    assert.equal(
      await code(
        harness.service.importKey({
          walletId: 'wallet-1',
          accountId: 'account-1',
          privateKey: `ed25519:${'2'.repeat(44)}`,
          password: 'wrong-password'
        })
      ),
      'incorrect-password'
    )
    assert.equal(
      await code(
        harness.service.importKey({
          walletId: 'wallet-1',
          accountId: 'account-1',
          privateKey: `ed25519:${'2'.repeat(44)}`,
          password: PASSWORD
        })
      ),
      'key-not-on-account'
    )
    assert.equal(
      await code(
        harness.service.opStatus({
          walletId: 'wallet-1',
          accountId: 'account-1',
          opId: 'op:missing'
        })
      ),
      'op-not-found'
    )

    harness.chain.keys.push({ publicKey: CALL_ONLY_KEY, permission: 'function-call' })
    harness.chain.keys.push({ publicKey: HASH_ONLY_KEY, permission: 'full-access' })
    const views = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    const callOnly = views.views.find(view => view.publicKey === CALL_ONLY_KEY)
    assert.ok(callOnly)
    assert.equal(callOnly.actions.includes('revoke'), false)
    assert.equal(callOnly.revoke.allowed, false)
    assert.equal(callOnly.revoke.allowed ? '' : callOnly.revoke.reason, 'function-call')
    assert.equal(
      await code(
        harness.service.revoke({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: HASH_ONLY_KEY,
          password: PASSWORD
        })
      ),
      'no-remaining-signable-key'
    )
    await savePrimary(harness.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    assert.equal(
      await code(
        harness.service.revoke({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ML_DSA_KEY,
          password: PASSWORD
        })
      ),
      'primary'
    )
    assert.equal(
      await code(
        harness.service.setPrimary({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: CALL_ONLY_KEY,
          password: PASSWORD
        })
      ),
      'not-signable'
    )
  })

  it('refuses to revoke the imported parent key of a private-key wallet', async () => {
    const harness = open()
    harness.state.account = account({
      walletKind: 'private-key',
      signer: {
        scheme: 'ed25519',
        publicKey: ED25519_KEY,
        signer: { kind: 'account' }
      }
    })
    harness.chain.keys = [
      { publicKey: ED25519_KEY, permission: 'full-access' },
      { publicKey: OTHER_ED25519_KEY, permission: 'full-access' }
    ]
    await harness.keys.save({ ...ed25519Record(), addedAt: CLOCK })
    await harness.keys.save({
      ...ed25519Record({
        publicKey: OTHER_ED25519_KEY,
        signer: { kind: 'attached-key', attachmentId: 'att-1', origin: 'generated' }
      }),
      addedAt: CLOCK
    })
    await harness.keys.setPrimary('wallet-1', 'account-1', CHAIN, OTHER_ED25519_KEY)
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    const imported = listed.views.find(view => view.publicKey === ED25519_KEY)
    const attached = listed.views.find(view => view.publicKey === OTHER_ED25519_KEY)
    assert.ok(imported)
    assert.ok(attached)
    assert.equal(imported.primary, false)
    assert.deepEqual(imported.revoke, { allowed: false, reason: 'imported-key' })
    assert.equal(imported.actions.includes('revoke'), false)
    assert.equal(attached.primary, true)
    assert.equal(
      await code(
        harness.service.revoke({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ED25519_KEY,
          password: PASSWORD
        })
      ),
      'imported-key'
    )
    assert.deepEqual(harness.chain.deleted, [])
  })

  it('drops the words when the attached-key slot cannot be saved', async () => {
    const harness = open()
    harness.slots.failPuts = 1
    const errorText = await code(
      harness.service.createDraft({
        walletId: 'wallet-1',
        accountId: 'account-1',
        scheme: 'ed25519'
      })
    )
    assert.equal(errorText, 'save-failed')
    assert.equal(JSON.stringify(harness.storage.snapshot()).includes('word0word'), false)
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 0)
  })

  it('rolls a new attached key back when the broadcast fails', async () => {
    const harness = open()
    const created = await draft(harness.service)
    assert.equal(JSON.stringify(harness.storage.snapshot()).includes('word0word'), false)
    assert.equal(created.words.length, 24)
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'draft',
          draftId: created.draftId,
          answers: ['wrong', WORDS[created.confirmIndexes[1]] ?? '']
        })
      ),
      'confirmation-mismatch'
    )
    harness.clock.value += 10 * 60 * 1000 + 1
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'draft',
          draftId: created.draftId,
          answers: [WORDS[created.confirmIndexes[0]] ?? '', WORDS[created.confirmIndexes[1]] ?? '']
        })
      ),
      'draft-expired'
    )
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 0)

    harness.clock.value = CLOCK
    const fresh = await draft(harness.service)
    harness.chain.mode = 'fail'
    const added = await harness.service.add({
      walletId: 'wallet-1',
      accountId: 'account-1',
      password: PASSWORD,
      source: 'draft',
      draftId: fresh.draftId,
      answers: [WORDS[fresh.confirmIndexes[0]] ?? '', WORDS[fresh.confirmIndexes[1]] ?? '']
    })
    await harness.service.idle()
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'failed')
    assert.equal(status.failureCode, 'insufficient-balance')
    assert.equal(
      (
        await harness.keys.readScope({
          walletId: 'wallet-1',
          accountId: 'account-1',
          chainId: CHAIN
        })
      ).records.length,
      0
    )
    assert.equal(harness.drafts.read(DRAFT_SCOPE, fresh.draftId)?.publicKey, fresh.publicKey)
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 1)
    assert.equal(harness.chain.calls, 1)
  })

  it('keeps a generated phrase encrypted and shows it again after the password', async () => {
    const harness = open()
    const created = await draft(harness.service)
    const slots = await harness.slots.listByKeyDomain('wallet-1')
    const sealed = slots[0]?.recoveryPhrase
    assert.ok(sealed)
    assert.equal(Buffer.from(sealed).toString('utf8').includes('word0word'), false)
    const added = await harness.service.add({
      walletId: 'wallet-1',
      accountId: 'account-1',
      password: PASSWORD,
      source: 'draft',
      draftId: created.draftId,
      answers: answers(created)
    })
    await harness.service.idle()
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'confirmed')
    const phrase = await harness.service.exportPhrase({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: ED25519_KEY,
      password: PASSWORD
    })
    assert.deepEqual(phrase.words, WORDS)
    assert.equal(
      await code(
        harness.service.exportPhrase({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ED25519_KEY,
          password: 'nope'
        })
      ),
      'incorrect-password'
    )
  })

  it('adds the first ML-DSA key from a new 24-word mnemonic', async () => {
    const harness = open()
    harness.chain.keys = [{ publicKey: ED25519_KEY, permission: 'full-access' }]
    assert.equal(
      await code(
        harness.service.add({
          walletId: 'wallet-1',
          accountId: 'account-1',
          password: PASSWORD,
          source: 'wallet-seed'
        })
      ),
      'source-unavailable'
    )
    assert.equal(
      await code(
        harness.service.previewWalletPhrase({
          walletId: 'wallet-1',
          accountId: 'account-1'
        })
      ),
      'source-unavailable'
    )
    await harness.keys.save({ ...ed25519Record(), addedAt: CLOCK })
    const created = await harness.service.createDraft({
      walletId: 'wallet-1',
      accountId: 'account-1',
      scheme: 'ml-dsa-65'
    })
    assert.equal(created.publicKey, OTHER_ML_DSA_KEY)
    assert.deepEqual(created.words, FRESH_WORDS)
    const added = await harness.service.add({
      walletId: 'wallet-1',
      accountId: 'account-1',
      password: PASSWORD,
      source: 'draft',
      draftId: created.draftId,
      answers: answers(created)
    })
    await harness.service.idle()
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'confirmed')
    const scope = await readAccountScope(harness.keys)
    const record = scope.records.find(item => item.publicKey === OTHER_ML_DSA_KEY)
    assert.equal(record?.signer.kind, 'attached-key')
    assert.equal(record?.signer.kind === 'attached-key' ? record.signer.origin : null, 'generated')
    harness.chain.keys.push({ publicKey: OTHER_ML_DSA_HASH, permission: 'full-access' })
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    const listedKey = listed.views.find(view => view.publicKey === OTHER_ML_DSA_KEY)
    assert.deepEqual(listedKey?.signer, record?.signer)
    assert.equal(listedKey?.hasRecoveryPhrase, true)
    const response = JSON.stringify(listed)
    assert.equal(response.includes('"authenticatedVault"'), false)
    assert.equal(response.includes('"recoveryPhrase"'), false)
    assert.equal(response.includes('"words"'), false)
    assert.equal(
      FRESH_WORDS.some(word => response.includes(word)),
      false
    )
    const phrase = await harness.service.exportPhrase({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: OTHER_ML_DSA_KEY,
      password: PASSWORD
    })
    assert.deepEqual(phrase.words, FRESH_WORDS)
    assert.notDeepEqual(phrase.words, WORDS)
  })

  it('leaves the current primary unchanged when set-primary fails', async () => {
    const harness = open()
    await savePrimary(harness.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    await harness.keys.save(ed25519Record({ nearAccountId: IMPLICIT }))
    harness.chain.mode = 'fail'
    const started = await harness.service.setPrimary({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: ED25519_KEY,
      password: PASSWORD
    })
    assert.equal('opId' in started, true)
    await harness.service.idle()
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(scope.primaryPublicKey, ML_DSA_KEY)
    const record = scope.records.find(item => item.publicKey === ED25519_KEY)
    assert.equal(record?.nearAccountId, IMPLICIT)
    assert.equal(record?.addedAt, undefined)
    const facts = nearMessageKeyFactsFromRecords({
      nearAccountId: ACCOUNT,
      records: scope.records,
      primaryPublicKey: scope.primaryPublicKey
    })
    assert.equal(nearEd25519MessageBlocked(facts), true)
  })

  it('rewrites a named implicit ed25519 key and clears the message block', async () => {
    const harness = open()
    await savePrimary(harness.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    await harness.keys.save(ed25519Record({ nearAccountId: IMPLICIT }))
    const started = await harness.service.setPrimary({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: ED25519_KEY,
      password: PASSWORD
    })
    assert.equal('opId' in started, true)
    await harness.service.idle()
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    const record = scope.records.find(item => item.publicKey === ED25519_KEY)
    assert.equal(record?.nearAccountId, ACCOUNT)
    assert.equal(typeof record?.addedAt, 'number')
    assert.equal(scope.primaryPublicKey, ED25519_KEY)
    assert.equal(harness.chain.calls, 1)
    assert.equal(
      nearEd25519MessageBlocked(
        nearMessageKeyFactsFromRecords({
          nearAccountId: ACCOUNT,
          records: scope.records,
          primaryPublicKey: scope.primaryPublicKey
        })
      ),
      false
    )
  })

  it('finishes a restarted add from the chain list without a second broadcast', async () => {
    const first = open()
    await first.keys.save(ed25519Record({ nearAccountId: IMPLICIT }))
    await savePrimary(first.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    first.chain.mode = 'restart'
    const started = await first.service.setPrimary({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: ED25519_KEY,
      password: PASSWORD
    })
    assert.equal('opId' in started, true)
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(first.chain.calls, 1)
    first.chain.mode = 'throw'
    const second = open({ storage: first.storage, chain: first.chain, slots: first.slots })
    await second.service.resume()
    await second.service.idle()
    assert.equal(first.chain.calls, 1)
    const scope = await first.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    const record = scope.records.find(item => item.publicKey === ED25519_KEY)
    assert.equal(record?.addedAt === undefined, false)
    assert.equal(scope.primaryPublicKey, ED25519_KEY)
    if ('opId' in started) {
      const status = await second.service.opStatus({
        walletId: 'wallet-1',
        accountId: 'account-1',
        opId: started.opId
      })
      assert.equal(status.status, 'confirmed')
    }
  })

  it('returns an export only after the password matches', async () => {
    const harness = open()
    await harness.keys.save(ed25519Record())
    harness.chain.keys.push({ publicKey: ED25519_KEY, permission: 'full-access' })
    assert.equal(
      await code(
        harness.service.importKey({
          walletId: 'wallet-1',
          accountId: 'account-1',
          privateKey: EXPORT_SECRET,
          password: PASSWORD
        })
      ),
      'already-added'
    )
    const rejected = await code(
      harness.service.exportKey({
        walletId: 'wallet-1',
        accountId: 'account-1',
        publicKey: ED25519_KEY,
        password: 'wrong-password'
      })
    )
    assert.equal(rejected, 'incorrect-password')
    assert.equal(harness.crypto.exports, 0)
    const exported = await harness.service.exportKey({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: ED25519_KEY,
      password: PASSWORD
    })
    assert.equal(exported.privateKey, EXPORT_SECRET)
    assert.equal(harness.crypto.exports, 1)
  })

  it('warns about another wallet primary and still revokes after the password', async () => {
    const harness = open()
    await savePrimary(harness.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    await harness.keys.save({ ...ed25519Record(), addedAt: CLOCK })
    await harness.keys.save({
      ...ed25519Record({ walletId: 'wallet-2', accountId: 'account-2' }),
      addedAt: CLOCK
    })
    await harness.keys.setPrimary('wallet-2', 'account-2', CHAIN, ED25519_KEY)
    harness.chain.keys.push({ publicKey: ED25519_KEY, permission: 'full-access' })
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(listed.balanceCoversAdd, true)
    assert.deepEqual(listed.otherWalletPrimaryPublicKeys, [ED25519_KEY])
    const revoked = await harness.service.revoke({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: ED25519_KEY,
      password: PASSWORD
    })
    await harness.service.idle()
    const own = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    const other = await harness.keys.readScope({
      walletId: 'wallet-2',
      accountId: 'account-2',
      chainId: CHAIN
    })
    assert.equal(
      own.records.some(item => item.publicKey === ED25519_KEY),
      false
    )
    assert.equal(
      other.records.some(item => item.publicKey === ED25519_KEY),
      false
    )
    assert.equal(own.primaryPublicKey, ML_DSA_KEY)
    assert.equal(other.primaryPublicKey, null)
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: revoked.opId
    })
    assert.equal(status.status, 'confirmed')
  })

  it('keeps an interrupted attached key until the chain list shows it', async () => {
    const harness = open()
    const created = await draft(harness.service)
    harness.chain.mode = 'hang'
    const added = await harness.service.add({
      walletId: 'wallet-1',
      accountId: 'account-1',
      password: PASSWORD,
      source: 'draft',
      draftId: created.draftId,
      answers: answers(created)
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(harness.chain.calls, 1)
    harness.service.cancel()
    await harness.service.idle()
    const before = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(
      before.records.some(record => record.publicKey === ED25519_KEY),
      true
    )
    assert.equal(
      before.records.find(record => record.publicKey === ED25519_KEY)?.addedAt,
      undefined
    )
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 1)
    harness.chain.keys.push({ publicKey: ED25519_KEY, permission: 'full-access' })
    harness.chain.mode = 'throw'
    await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    await harness.service.idle()
    const after = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(
      typeof after.records.find(record => record.publicKey === ED25519_KEY)?.addedAt,
      'number'
    )
    assert.equal(harness.chain.calls, 1)
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'confirmed')
  })

  it('rejects a second mutation while one operation is in flight', async () => {
    const harness = open()
    await harness.keys.save(ed25519Record({ nearAccountId: IMPLICIT }))
    harness.chain.mode = 'hang'
    const started = await harness.service.setPrimary({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: ED25519_KEY,
      password: PASSWORD
    })
    assert.equal('opId' in started, true)
    assert.equal(
      await code(
        harness.service.setPrimary({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ED25519_KEY,
          password: PASSWORD
        })
      ),
      'operation-in-progress'
    )
  })

  it('does not store a mnemonic that is not a full-access key on this account', async () => {
    const harness = open()
    harness.crypto.mnemonicKeys = [
      { scheme: 'ed25519', publicKey: OTHER_ED25519_KEY, vault: VAULT }
    ]
    assert.equal(
      await code(
        harness.service.importKey({
          walletId: 'wallet-1',
          accountId: 'account-1',
          privateKey: Array.from({ length: 12 }, () => 'abandon').join(' '),
          password: PASSWORD
        })
      ),
      'key-not-on-account'
    )
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(scope.records.length, 0)
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 0)
  })

  it('stores a matching mnemonic and can export its phrase', async () => {
    const harness = open()
    const phrase = Array.from({ length: 12 }, () => 'abandon').join(' ')
    harness.chain.keys.push({ publicKey: ED25519_KEY, permission: 'full-access' })
    harness.crypto.mnemonicKeys = [{ scheme: 'ed25519', publicKey: ED25519_KEY, vault: VAULT }]
    const imported = await harness.service.importKey({
      walletId: 'wallet-1',
      accountId: 'account-1',
      privateKey: phrase,
      password: PASSWORD
    })
    assert.equal(imported.publicKey, ED25519_KEY)
    const exported = await harness.service.exportPhrase({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: ED25519_KEY,
      password: PASSWORD
    })
    assert.deepEqual(exported.words, phrase.split(' '))
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(listed.views.find(view => view.publicKey === ED25519_KEY)?.hasRecoveryPhrase, true)
  })

  it('turns a matching ledger key into an on-chain record', async () => {
    const harness = open()
    harness.chain.keys.push({ publicKey: OTHER_ED25519_KEY, permission: 'full-access' })
    const before = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(
      before.views.find(view => view.publicKey === OTHER_ED25519_KEY)?.presence,
      'not-on-device'
    )
    assert.equal(
      await code(
        harness.service.importHardware({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ED25519_KEY,
          derivationPath: "m/44'/397'/0'/0'/0'",
          password: PASSWORD
        })
      ),
      'key-not-on-account'
    )
    const imported = await harness.service.importHardware({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: OTHER_ED25519_KEY,
      derivationPath: "m/44'/397'/0'/0'/0'",
      password: PASSWORD
    })
    assert.equal(imported.publicKey, OTHER_ED25519_KEY)
    const after = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(
      after.views.find(view => view.publicKey === OTHER_ED25519_KEY)?.presence,
      'on-chain'
    )
  })

  it('rejects an access-key message from outside the extension page', () => {
    const message = { type: 'NEAR_ACCESS_KEYS_LIST', walletId: 'wallet-1', accountId: 'account-1' }
    assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...message, chainId: CHAIN }))
    assert.equal(parseTrustedExtensionRuntimeMessage(message).type, message.type)
    assert.equal(
      parseTrustedExtensionRuntimeMessage({
        type: 'NEAR_ACCESS_KEY_VERIFY_PASSWORD',
        walletId: 'wallet-1',
        accountId: 'account-1',
        password: PASSWORD
      }).type,
      'NEAR_ACCESS_KEY_VERIFY_PASSWORD'
    )
    assert.equal(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/index.html` },
        EXTENSION_ID
      ),
      true
    )
    assert.equal(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/popup.html`, tab: { id: 4 } },
        EXTENSION_ID
      ),
      false
    )
  })

  it('deletes a hash-only key with the public key recovered from NearBlocks', async () => {
    const chain = new ChainFake()
    chain.keys.push({ publicKey: HASH_ONLY_KEY, permission: 'full-access' })
    const harness = open({
      storage: memoryStorage(),
      chain,
      slots: new SlotStore(),
      resolveMlDsaPublicKey: input =>
        resolveNearBlocksMlDsaPublicKey(input, async url =>
          nearBlocksBody(url, HASH_ONLY_PUBLIC_KEY)
        )
    })
    await savePrimary(harness.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    const revoked = await harness.service.revoke({
      walletId: 'wallet-1',
      accountId: 'account-1',
      publicKey: HASH_ONLY_KEY,
      password: PASSWORD
    })
    await harness.service.idle()
    assert.deepEqual(chain.deleted, [HASH_ONLY_PUBLIC_KEY])
    assert.equal(
      (await harness.keys.readAll()).records.some(
        record => record.publicKey === HASH_ONLY_PUBLIC_KEY
      ),
      false
    )
    assert.equal(
      (
        await harness.service.opStatus({
          walletId: 'wallet-1',
          accountId: 'account-1',
          opId: revoked.opId
        })
      ).status,
      'confirmed'
    )

    const mismatched = open({
      storage: memoryStorage(),
      chain: new ChainFake(),
      slots: new SlotStore(),
      resolveMlDsaPublicKey: input =>
        resolveNearBlocksMlDsaPublicKey(input, async url => nearBlocksBody(url, OTHER_ML_DSA_KEY))
    })
    mismatched.chain.keys.push({ publicKey: HASH_ONLY_KEY, permission: 'full-access' })
    await savePrimary(mismatched.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    assert.equal(
      await code(
        mismatched.service.revoke({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: HASH_ONLY_KEY,
          password: PASSWORD
        })
      ),
      'hash-only'
    )
    assert.deepEqual(mismatched.chain.deleted, [])
  })

  it('drops a confirmed attached key that a successful chain read no longer lists', async () => {
    const harness = open()
    const record = attachedMlDsa(CLOCK)
    await harness.keys.save(record)
    await harness.keys.setPrimary(
      record.walletId,
      record.accountId,
      record.chainId,
      record.publicKey
    )
    await saveAttachedSlot(harness.slots, record)
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(
      listed.views.some(view => view.publicKey === OTHER_ML_DSA_KEY),
      false
    )
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(
      scope.records.some(item => item.publicKey === OTHER_ML_DSA_KEY),
      false
    )
    assert.equal(scope.primaryPublicKey, null)
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 0)
  })

  it('drops an attached key whose confirmation was already cleared', async () => {
    const harness = open()
    const record = attachedMlDsa()
    await harness.keys.save(record)
    await saveAttachedSlot(harness.slots, record)
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(
      listed.views.some(view => view.publicKey === OTHER_ML_DSA_KEY),
      false
    )
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(
      scope.records.some(item => item.publicKey === OTHER_ML_DSA_KEY),
      false
    )
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 0)
  })

  it('drops an unconfirmed ed25519 sibling that is not on the named account', async () => {
    const harness = open()
    await savePrimary(harness.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    await harness.keys.save(ed25519Record({ nearAccountId: IMPLICIT }))
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(
      listed.views.some(view => view.publicKey === ED25519_KEY),
      false
    )
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(
      scope.records.some(item => item.publicKey === ED25519_KEY),
      false
    )
    assert.equal(scope.primaryPublicKey, ML_DSA_KEY)
  })

  it('binds an ed25519 sibling that is still full access on the named account', async () => {
    const harness = open()
    await harness.keys.save(ed25519Record({ nearAccountId: IMPLICIT }))
    harness.chain.keys.push({ publicKey: ED25519_KEY, permission: 'full-access' })
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(listed.views.find(view => view.publicKey === ED25519_KEY)?.presence, 'on-chain')
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    const record = scope.records.find(item => item.publicKey === ED25519_KEY)
    assert.equal(record?.nearAccountId, ACCOUNT)
    assert.equal(typeof record?.addedAt, 'number')
  })

  it('keeps a wallet-seed key that has not been confirmed on chain', async () => {
    const harness = open()
    await harness.keys.save({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: OTHER_ML_DSA_KEY,
      publicKeyHash: OTHER_ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    const view = listed.views.find(item => item.publicKey === OTHER_ML_DSA_KEY)
    assert.equal(view?.presence, 'not-added')
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(
      scope.records.some(item => item.publicKey === OTHER_ML_DSA_KEY),
      true
    )
  })

  it('keeps an attached key while its add is still prepared', async () => {
    const harness = open()
    const record = attachedMlDsa()
    await harness.keys.save(record)
    await savePreparedAdd(harness.storage, record)
    harness.chain.mode = 'hang'
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(harness.chain.calls, 1)
    assert.equal(
      listed.views.some(view => view.publicKey === OTHER_ML_DSA_KEY),
      true
    )
    harness.service.cancel()
    await harness.service.idle()
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(
      scope.records.some(item => item.publicKey === OTHER_ML_DSA_KEY),
      true
    )
  })

  it('keeps a confirmed key when the chain read is unavailable', async () => {
    const harness = open()
    await harness.keys.save(attachedMlDsa(CLOCK))
    harness.chain.status = 'unavailable'
    assert.equal(
      await code(harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })),
      'rpc-failed'
    )
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(scope.records.find(item => item.publicKey === OTHER_ML_DSA_KEY)?.addedAt, CLOCK)
  })

  it('keeps a confirmed key that remains on chain as a function call', async () => {
    const harness = open()
    await harness.keys.save({ ...ed25519Record({ publicKey: CALL_ONLY_KEY }), addedAt: CLOCK })
    harness.chain.keys.push({ publicKey: CALL_ONLY_KEY, permission: 'function-call' })
    await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    const scope = await harness.keys.readScope({
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN
    })
    assert.equal(scope.records.find(item => item.publicKey === CALL_ONLY_KEY)?.addedAt, CLOCK)
  })

  it('makes an imported full-access key primary when the account has none', async () => {
    const harness = open()
    const phrase = Array.from({ length: 12 }, () => 'abandon').join(' ')
    harness.chain.keys = [{ publicKey: ED25519_KEY, permission: 'full-access' }]
    harness.crypto.mnemonicKeys = [{ scheme: 'ed25519', publicKey: ED25519_KEY, vault: VAULT }]
    const imported = await harness.service.importKey({
      walletId: 'wallet-1',
      accountId: 'account-1',
      privateKey: phrase,
      password: PASSWORD
    })
    assert.equal(imported.publicKey, ED25519_KEY)
    const scope = await readAccountScope(harness.keys)
    assert.equal(scope.primaryPublicKey, ED25519_KEY)
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(listed.views.find(view => view.publicKey === ED25519_KEY)?.primary, true)
  })

  it('keeps the current primary when another full-access key is imported', async () => {
    const harness = open()
    await savePrimary(harness.keys, ed25519Record())
    harness.chain.keys = [
      { publicKey: ED25519_KEY, permission: 'full-access' },
      { publicKey: ML_DSA_KEY, permission: 'full-access' }
    ]
    harness.crypto.mnemonicKeys = [
      { scheme: 'ml-dsa-65', publicKey: ML_DSA_KEY, publicKeyHash: ML_DSA_HASH, vault: VAULT }
    ]
    const imported = await harness.service.importKey({
      walletId: 'wallet-1',
      accountId: 'account-1',
      privateKey: Array.from({ length: 24 }, () => 'abandon').join(' '),
      password: PASSWORD
    })
    assert.equal(imported.publicKey, ML_DSA_KEY)
    const scope = await readAccountScope(harness.keys)
    assert.equal(scope.primaryPublicKey, ED25519_KEY)
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(listed.views.find(view => view.publicKey === ED25519_KEY)?.primary, true)
    assert.equal(listed.views.find(view => view.publicKey === ML_DSA_KEY)?.primary, false)
    assert.equal((await readAccountScope(harness.keys)).primaryPublicKey, ED25519_KEY)
  })

  it('drops an imported account key that a successful chain read no longer lists', async () => {
    const harness = open()
    await harness.keys.save(ed25519Record())
    await harness.keys.setPrimary('wallet-1', 'account-1', CHAIN, ED25519_KEY)
    harness.chain.keys = [{ publicKey: ML_DSA_KEY, permission: 'full-access' }]
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(
      listed.views.some(view => view.publicKey === ED25519_KEY),
      false
    )
    const scope = await readAccountScope(harness.keys)
    assert.equal(
      scope.records.some(item => item.publicKey === ED25519_KEY),
      false
    )
    assert.equal(scope.primaryPublicKey, null)
  })

  it('chooses the remaining on-chain key after reconcile drops the primary', async () => {
    const harness = open()
    await harness.keys.save({ ...ed25519Record(), addedAt: CLOCK })
    await savePrimary(harness.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    harness.chain.keys = [{ publicKey: ED25519_KEY, permission: 'full-access' }]
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(
      listed.views.some(view => view.publicKey === ML_DSA_KEY),
      false
    )
    assert.equal(listed.views.find(view => view.publicKey === ED25519_KEY)?.primary, true)
    assert.equal((await readAccountScope(harness.keys)).primaryPublicKey, ED25519_KEY)
  })

  it('leaves primary unset when the only local key cannot be chosen', async () => {
    const notAdded = open()
    await notAdded.keys.save(ed25519Record())
    notAdded.chain.keys = [{ publicKey: ML_DSA_KEY, permission: 'full-access' }]
    await notAdded.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal((await readAccountScope(notAdded.keys)).primaryPublicKey, null)

    const functionCall = open()
    await functionCall.keys.save({ ...ed25519Record({ publicKey: CALL_ONLY_KEY }), addedAt: CLOCK })
    functionCall.chain.keys = [{ publicKey: CALL_ONLY_KEY, permission: 'function-call' }]
    await functionCall.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal((await readAccountScope(functionCall.keys)).primaryPublicKey, null)

    const hardware = open()
    await hardware.keys.save({
      ...ed25519Record({ publicKey: OTHER_ED25519_KEY }),
      addedAt: CLOCK,
      signer: { kind: 'hardware', vendor: 'ledger', derivationPath: "m/44'/397'/0'/0'/1'" }
    })
    hardware.chain.keys = [{ publicKey: OTHER_ED25519_KEY, permission: 'full-access' }]
    await hardware.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal((await readAccountScope(hardware.keys)).primaryPublicKey, null)
  })

  it('chooses the ML-DSA key when the account has no primary', async () => {
    const harness = open()
    await harness.keys.save({ ...ed25519Record(), addedAt: CLOCK })
    await harness.keys.save(mlDsaRecord(ML_DSA_KEY, ML_DSA_HASH, CLOCK + 50))
    harness.chain.keys = [
      { publicKey: ED25519_KEY, permission: 'full-access' },
      { publicKey: ML_DSA_KEY, permission: 'full-access' }
    ]
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(listed.views.find(view => view.publicKey === ML_DSA_KEY)?.primary, true)
    assert.equal(listed.views.find(view => view.publicKey === ED25519_KEY)?.primary, false)
    assert.equal((await readAccountScope(harness.keys)).primaryPublicKey, ML_DSA_KEY)
  })

  it('chooses the earlier added key, then the smaller public key', async () => {
    const earlier = open()
    await earlier.keys.save({ ...ed25519Record(), addedAt: CLOCK + 20 })
    await earlier.keys.save({
      ...ed25519Record({ publicKey: OTHER_ED25519_KEY }),
      addedAt: CLOCK
    })
    earlier.chain.keys = [
      { publicKey: ED25519_KEY, permission: 'full-access' },
      { publicKey: OTHER_ED25519_KEY, permission: 'full-access' }
    ]
    await earlier.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal((await readAccountScope(earlier.keys)).primaryPublicKey, OTHER_ED25519_KEY)

    const smaller = ED25519_KEY < OTHER_ED25519_KEY ? ED25519_KEY : OTHER_ED25519_KEY
    const tied = open()
    await tied.keys.save({ ...ed25519Record({ publicKey: ED25519_KEY }), addedAt: CLOCK })
    await tied.keys.save({ ...ed25519Record({ publicKey: OTHER_ED25519_KEY }), addedAt: CLOCK })
    tied.chain.keys = [
      { publicKey: ED25519_KEY, permission: 'full-access' },
      { publicKey: OTHER_ED25519_KEY, permission: 'full-access' }
    ]
    const tiedList = await tied.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(tiedList.views.find(view => view.publicKey === smaller)?.primary, true)
    assert.equal((await readAccountScope(tied.keys)).primaryPublicKey, smaller)

    const missingAddedAt = ED25519_KEY < OTHER_ED25519_KEY ? ED25519_KEY : OTHER_ED25519_KEY
    const presentAddedAt = missingAddedAt === ED25519_KEY ? OTHER_ED25519_KEY : ED25519_KEY
    const imported = open()
    await imported.keys.save(ed25519Record({ publicKey: missingAddedAt }))
    imported.chain.keys = [
      { publicKey: missingAddedAt, permission: 'full-access' },
      { publicKey: presentAddedAt, permission: 'full-access' }
    ]
    imported.crypto.mnemonicKeys = [{ scheme: 'ed25519', publicKey: presentAddedAt, vault: VAULT }]
    const saved = await imported.service.importKey({
      walletId: 'wallet-1',
      accountId: 'account-1',
      privateKey: Array.from({ length: 12 }, () => 'abandon').join(' '),
      password: PASSWORD
    })
    assert.equal(saved.publicKey, presentAddedAt)
    assert.equal((await readAccountScope(imported.keys)).primaryPublicKey, presentAddedAt)
  })

  it('rejects a new phrase when the account signer is not a full-access key on this account', async () => {
    const harness = open()
    const created = await draft(harness.service)
    const original = harness.drafts.read(DRAFT_SCOPE, created.draftId)
    assert.ok(original)
    harness.chain.keys = [{ publicKey: OTHER_ED25519_KEY, permission: 'full-access' }]

    assert.equal(
      await code(
        harness.service.createDraft({
          walletId: 'wallet-1',
          accountId: 'account-1',
          scheme: 'ed25519'
        })
      ),
      'primary-unavailable'
    )
    assert.equal(harness.drafts.read(DRAFT_SCOPE, created.draftId)?.publicKey, created.publicKey)
    const slots = await harness.slots.listByKeyDomain('wallet-1')
    assert.equal(slots.length, 1)
    assert.equal(slots[0]?.attachmentId, original.attachmentId)

    assert.equal(await code(submitDraft(harness.service, created)), 'primary-unavailable')
    assert.equal(
      harness.drafts.read(DRAFT_SCOPE, created.draftId)?.attachmentId,
      original.attachmentId
    )
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 1)
    assert.equal(
      (await readAccountScope(harness.keys)).records.some(
        record => record.publicKey === created.publicKey
      ),
      false
    )
  })

  it('signs with another local full-access key when the primary is not on this account', async () => {
    const harness = open()
    await savePrimary(harness.keys, {
      walletId: 'wallet-1',
      accountId: 'account-1',
      chainId: CHAIN,
      nearAccountId: ACCOUNT,
      scheme: 'ml-dsa-65',
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      signer: { kind: 'wallet-seed', accountIndex: 0 }
    })
    await harness.keys.save({ ...ed25519Record(), addedAt: CLOCK })
    harness.chain.keys = [{ publicKey: ED25519_KEY, permission: 'full-access' }]
    harness.state.account = account({
      signer: {
        scheme: 'ml-dsa-65',
        publicKey: ML_DSA_KEY,
        signer: { kind: 'wallet-seed', accountIndex: 0 }
      }
    })
    const created = await harness.service.createDraft({
      walletId: 'wallet-1',
      accountId: 'account-1',
      scheme: 'ml-dsa-65'
    })
    const added = await submitDraft(harness.service, created)
    await harness.service.idle()
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'confirmed')
    assert.deepEqual(harness.chain.executedSigningPublicKeys, [ED25519_KEY])
  })

  it('keeps a prepared add when access-key-not-found still lists the signing key', async () => {
    const harness = open()
    const created = await draft(harness.service)
    harness.chain.mode = 'access-key-not-found'
    const added = await submitDraft(harness.service, created)
    await harness.service.idle()
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'pending')
    assert.equal(status.failureCode, undefined)
    assert.equal(harness.drafts.read(DRAFT_SCOPE, created.draftId)?.publicKey, created.publicKey)
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 1)
    assert.equal(
      (await readAccountScope(harness.keys)).records.some(
        record => record.publicKey === created.publicKey
      ),
      true
    )
  })

  it('fails the add when access-key-not-found and the signing key is absent', async () => {
    const harness = open()
    const created = await draft(harness.service)
    const original = harness.drafts.read(DRAFT_SCOPE, created.draftId)
    assert.ok(original)
    harness.chain.mode = 'access-key-not-found-drop-signer'
    const added = await submitDraft(harness.service, created)
    await harness.service.idle()
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'failed')
    assert.equal(status.failureCode, 'access-key-not-found')
    assert.equal(
      harness.drafts.read(DRAFT_SCOPE, created.draftId)?.attachmentId,
      original.attachmentId
    )
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 1)
    assert.equal(
      (await readAccountScope(harness.keys)).records.some(
        record => record.publicKey === created.publicKey
      ),
      false
    )
  })

  it('retries a prepared add from opStatus after rpc-failed', async () => {
    const harness = open()
    const created = await draft(harness.service)
    harness.chain.mode = 'rpc-failed'
    const added = await submitDraft(harness.service, created)
    await harness.service.idle()
    const callsAfterSettle = harness.chain.calls
    const pending = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(pending.status, 'pending')
    assert.equal(pending.failureCode, undefined)
    assert.equal(harness.chain.calls > callsAfterSettle, true)
    harness.chain.mode = 'confirm'
    const settled = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(settled.status, 'confirmed')
    assert.equal(harness.drafts.read(DRAFT_SCOPE, created.draftId), null)
  })

  it('fails the add when signing fails', async () => {
    const harness = open()
    const created = await draft(harness.service)
    harness.chain.mode = 'signing-failed'
    const added = await submitDraft(harness.service, created)
    await harness.service.idle()
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'failed')
    assert.equal(status.failureCode, 'signing-failed')
  })

  it('removes the confirmation draft only after a generated add confirms', async () => {
    const harness = open()
    const created = await draft(harness.service)
    const added = await submitDraft(harness.service, created)
    assert.equal(harness.drafts.read(DRAFT_SCOPE, created.draftId)?.publicKey, created.publicKey)
    await harness.service.idle()
    const status = await harness.service.opStatus({
      walletId: 'wallet-1',
      accountId: 'account-1',
      opId: added.opId
    })
    assert.equal(status.status, 'confirmed')
    assert.equal(harness.drafts.read(DRAFT_SCOPE, created.draftId), null)
    const record = (await readAccountScope(harness.keys)).records.find(
      item => item.publicKey === created.publicKey
    )
    assert.equal(typeof record?.addedAt, 'number')
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 1)
  })
})

function attachedMlDsa(addedAt?: number): NearAccessKeyRecord {
  return {
    walletId: 'wallet-1',
    accountId: 'account-1',
    chainId: CHAIN,
    nearAccountId: ACCOUNT,
    scheme: 'ml-dsa-65',
    publicKey: OTHER_ML_DSA_KEY,
    publicKeyHash: OTHER_ML_DSA_HASH,
    signer: { kind: 'attached-key', attachmentId: 'attached:ml', origin: 'generated' },
    ...(addedAt === undefined ? {} : { addedAt })
  }
}

async function savePreparedAdd(
  storage: ReturnType<typeof memoryStorage>,
  record: Extract<NearAccessKeyRecord, { scheme: 'ml-dsa-65' }>
): Promise<void> {
  if (record.signer.kind !== 'attached-key') throw new Error('expected an attached key')
  const ops = createNearAccessKeyOpStore(storage, lock)
  await ops.save({
    opId: 'op:prepared-add',
    network: 'testnet',
    walletId: record.walletId,
    accountId: record.accountId,
    chainId: record.chainId,
    keyDomainId: record.walletId,
    nearAccountId: record.nearAccountId,
    publicKey: record.publicKey,
    scheme: record.scheme,
    action: 'add',
    setPrimary: false,
    rewriteNearAccountId: null,
    rollback: 'new-attached',
    attachmentId: record.signer.attachmentId,
    signingPublicKey: ML_DSA_KEY,
    signingAccountIndex: 0,
    targetAccountIndex: 0,
    createdAt: CLOCK,
    phase: 'prepared'
  })
}

async function saveAttachedSlot(
  slots: SlotStore,
  record: Extract<NearAccessKeyRecord, { scheme: 'ml-dsa-65' }>
): Promise<void> {
  if (record.signer.kind !== 'attached-key') throw new Error('expected an attached key')
  const ids = {
    keyDomainId: record.walletId,
    accountId: record.accountId,
    attachmentId: record.signer.attachmentId,
    credentialGenerationId: 'generation-1'
  }
  const vault = new Uint8Array(8 + 32 + 1)
  vault.set(new TextEncoder().encode('NOIRCEV2'))
  await slots.put({
    version: NEAR_ATTACHED_KEY_SLOT_VERSION,
    slotId: nearAttachedKeySlotId(ids),
    ...ids,
    scheme: record.scheme,
    origin: record.signer.origin,
    publicKey: record.publicKey,
    authenticatedVault: vault
  })
}
