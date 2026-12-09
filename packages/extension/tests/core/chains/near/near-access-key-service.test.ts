import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { base58 } from '@scure/base'

import { createNearAccessKeyDraftStore } from '../../../../src/background/near/near-access-key-drafts.ts'
import { createNearAccessKeyOpStore } from '../../../../src/background/near/near-access-key-ops.ts'
import {
  createNearAccessKeyService,
  NearAccessKeyRequestError,
  type NearAccessKeyAccountContext,
  type NearAccessKeyChainPort,
  type NearAccessKeyCryptoPort,
  type NearAccessKeyService
} from '../../../../src/background/near/near-access-key-service.ts'
import {
  createNearAccessKeyStore,
  type NearAccessKeyRecord,
  type NearAccessKeyStoragePort,
  type NearChainAccessKey
} from '../../../../src/core/chains/near/access-keys/index.ts'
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
import { MemoryNearAttachedKeySlotStore } from '../../../../src/infrastructure/keyring/near-attached-keys/slot.ts'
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

type ChainMode = 'confirm' | 'fail' | 'hang' | 'restart' | 'throw'

class ChainFake implements NearAccessKeyChainPort {
  keys: NearChainAccessKey[] = [{ publicKey: ML_DSA_KEY, permission: 'full-access' }]
  status: 'ready' | 'missing' | 'unavailable' = 'ready'
  balance = true
  mode: ChainMode = 'confirm'
  calls = 0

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
    if (this.mode === 'throw') return Promise.reject(new Error('second-broadcast'))
    if (this.mode === 'fail')
      return Promise.resolve({ status: 'failed', code: 'insufficient-balance' })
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
}) {
  const storage = shared?.storage ?? memoryStorage()
  const chain = shared?.chain ?? new ChainFake()
  const slots = shared?.slots ?? new SlotStore()
  const clock = { value: CLOCK }
  const keys = createNearAccessKeyStore(storage, lock)
  const ops = createNearAccessKeyOpStore(storage, lock)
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
    createAttachedKey: async () => ({
      words: WORDS.join(' '),
      publicKey: ED25519_KEY,
      vault: VAULT
    }),
    derivePublicKey: async () => crypto.derived,
    importPrivateKey: async () => crypto.imported,
    exportPrivateKey: async () => {
      crypto.exports += 1
      return EXPORT_SECRET
    }
  }
  const service = createNearAccessKeyService({
    now: () => clock.value,
    keys,
    ops,
    drafts: createNearAccessKeyDraftStore(() => clock.value),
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
    crypto: crypto as NearAccessKeyCryptoPort
  })
  return { service, chain, slots, keys, storage, clock, state, crypto }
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

async function savePrimary(
  keys: ReturnType<typeof createNearAccessKeyStore>,
  record: NearAccessKeyRecord
) {
  await keys.save({ ...record, addedAt: CLOCK })
  await keys.setPrimary(record.walletId, record.accountId, record.chainId, record.publicKey)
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
    harness.state.account = account({ walletKind: 'ledger', management: 'ledger', signer: null })
    const listed = await harness.service.list({ walletId: 'wallet-1', accountId: 'account-1' })
    assert.equal(listed.addOptions.available, false)
    assert.equal(listed.addOptions.available ? '' : listed.addOptions.reason, 'ledger')
    assert.equal(
      await code(
        harness.service.revoke({
          walletId: 'wallet-1',
          accountId: 'account-1',
          publicKey: ML_DSA_KEY,
          password: PASSWORD
        })
      ),
      'ledger'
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
      'primary-unavailable'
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
      'hash-only'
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
    assert.equal((await harness.slots.listByKeyDomain('wallet-1')).length, 0)
    assert.equal(harness.chain.calls, 1)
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
    assert.equal(own.records.find(item => item.publicKey === ED25519_KEY)?.addedAt, undefined)
    assert.equal(other.records.find(item => item.publicKey === ED25519_KEY)?.addedAt, undefined)
    assert.equal(own.primaryPublicKey, ML_DSA_KEY)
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

  it('rejects an access-key message from outside the extension page', () => {
    const message = { type: 'NEAR_ACCESS_KEYS_LIST', walletId: 'wallet-1', accountId: 'account-1' }
    assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...message, chainId: CHAIN }))
    assert.equal(parseTrustedExtensionRuntimeMessage(message).type, message.type)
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
})
