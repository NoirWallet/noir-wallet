import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { nearAccountCreateUrl } from '../../../../src/config/near-account-creation.ts'
import {
  encodeNearBase58,
  nearImplicitAccountIdFromPublicKey
} from '../../../../src/core/chains/near/identifiers.ts'
import { NEAR_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../../../src/core/chains/near/keys/public-key.ts'
import {
  NEAR_FULL_ACCESS_KEYS_STORAGE_KEY,
  createNearAccessKeyStore,
  type NearAccessKeyStoragePort
} from '../../../../src/core/chains/near/access-keys/index.ts'
import {
  NEAR_ACCOUNT_CREATE_TIMEOUT_MS,
  NearAccountCreateInvalidResponseError,
  NearAccountCreateResponseError,
  NearAccountCreationRequestError,
  submitNearAccountCreation,
  type NearAccountCreationRejectionReason
} from '../../../../src/infrastructure/chains/near/account-creation/index.ts'
import { observeNearAccountAccess } from '../../../../src/background/near/near-account-access-observation.ts'
import { selectNearAccountCreationKey } from '../../../../src/background/near/near-account-creation-key.ts'
import {
  NEAR_IDENTITY_PIN_STORAGE_KEY,
  createNearIdentityPinStore
} from '../../../../src/background/near/near-identity-pin.ts'
import {
  NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY,
  NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS,
  createNearAccountCreationController,
  createNearAccountCreationIntentStore,
  refreshPinnedNearIdentityAfterCreation,
  type NearAccountAccessObservation,
  type NearAccountCreationChain,
  type NearAccountCreationDiagnosticStage,
  type NearAccountCreationKeyMaterial
} from '../../../../src/background/near/near-named-account.ts'
import { parseTrustedExtensionRuntimeMessage } from '../../../../src/lib/runtime-message-security.ts'

const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const IMPLICIT = nearImplicitAccountIdFromPublicKey(PUBLIC_KEY)
const ML_DSA_PUBLIC_KEY = `ml-dsa-65:${encodeNearBase58(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(7))}`
const PEA = 'ab'.repeat(32)
const EVM_ADDRESS = `0x${'ab'.repeat(20)}`
const TEST_URL = 'https://near-account-creation.test/v1/near/accounts/create'
const TRANSACTION_HASH = '6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const SIGNER_ID = 'jakitest.near'
const SCOPE = { walletId: 'wallet-1', accountId: 'account-1' }
const LIVE_HOSTS = ['apinoir.refburrow.top', 'api.zknoir.com']

const OTHER_PUBLIC_KEY = `ed25519:${encodeNearBase58(new Uint8Array(32).fill(9))}`
const successBody = {
  code: 0,
  data: {
    account_id: 'alice.near',
    new_public_keys: [PUBLIC_KEY],
    tx_hash: TRANSACTION_HASH,
    signer_id: SIGNER_ID
  }
}

function assertNotLive(url: string): void {
  const host = new URL(url).host
  if (LIVE_HOSTS.includes(host)) throw new Error(`live account creation host ${host}`)
}

function ed25519Material(
  privateExecutionAddress: string | null = null
): NearAccountCreationKeyMaterial {
  return {
    accountIndex: 0,
    implicitAddress: IMPLICIT,
    privateExecutionAddress,
    keys: [{ scheme: 'ed25519', publicKey: PUBLIC_KEY, signer: { kind: 'account' } }]
  }
}

function bothKeysMaterial(accountIndex = 0): NearAccountCreationKeyMaterial {
  return {
    accountIndex,
    implicitAddress: IMPLICIT,
    privateExecutionAddress: null,
    keys: [
      { scheme: 'ed25519', publicKey: PUBLIC_KEY, signer: { kind: 'account' } },
      {
        scheme: 'ml-dsa-65',
        publicKey: ML_DSA_PUBLIC_KEY,
        signer: { kind: 'wallet-seed', accountIndex }
      }
    ]
  }
}

function memoryRecordStorage() {
  const data = new Map<string, unknown>()
  return {
    async get(key: string) {
      return data.has(key) ? structuredClone(data.get(key)) : undefined
    },
    async set(key: string, value: unknown) {
      data.set(key, structuredClone(value))
    },
    snapshot() {
      return structuredClone(Object.fromEntries(data)) as Record<string, unknown>
    }
  }
}

function memoryAccessStorage(): NearAccessKeyStoragePort & { snapshot(): unknown } {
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

function queueLock() {
  let tail = Promise.resolve()
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const run = tail.then(operation, operation)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}

function successResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('NEAR account creation client', () => {
  it('selects the create URL from the build channel', () => {
    assert.equal(
      nearAccountCreateUrl('development'),
      'https://apinoir.refburrow.top/v1/near/accounts/create'
    )
    assert.equal(nearAccountCreateUrl('beta'), nearAccountCreateUrl('development'))
    assert.equal(
      nearAccountCreateUrl('production'),
      'https://api.zknoir.com/v1/near/accounts/create'
    )
    assert.throws(() => nearAccountCreateUrl('preview'), /channel is invalid/)
  })

  it('posts a named account and an implicit account without calling the live hosts', async () => {
    const calls: { url: string; timeoutMs?: number; body: unknown }[] = []
    const named = await submitNearAccountCreation(
      {
        kind: 'named',
        accountId: 'alice.near',
        publicKeys: [PUBLIC_KEY],
        privateExecutionAddress: PEA,
        url: TEST_URL
      },
      async (url, init) => {
        assertNotLive(String(url))
        calls.push({
          url: String(url),
          timeoutMs: init?.timeoutMs,
          body: JSON.parse(String(init?.body))
        })
        return successBody
      }
    )
    const implicitBody = {
      code: 0,
      data: { ...successBody.data, account_id: IMPLICIT }
    }
    const implicit = await submitNearAccountCreation({
      kind: 'implicit',
      accountId: IMPLICIT,
      publicKeys: [PUBLIC_KEY],
      privateExecutionAddress: PEA,
      url: TEST_URL,
      fetchImpl: async (url, init) => {
        assertNotLive(String(url))
        calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
        return successResponse(implicitBody)
      }
    })
    assert.equal(named.accountId, 'alice.near')
    assert.equal(implicit.accountId, IMPLICIT)
    assert.equal(calls[0].timeoutMs, NEAR_ACCOUNT_CREATE_TIMEOUT_MS)
    assert.equal(calls[0].timeoutMs, 60_000)
    assert.deepEqual(calls[0].body, {
      new_account_id: 'alice.near',
      new_public_keys: [PUBLIC_KEY]
    })
    assert.deepEqual(calls[1].body, { new_account_id: IMPLICIT, new_public_keys: [PUBLIC_KEY] })
    assert.equal(
      calls.every(call => call.url === TEST_URL),
      true
    )
  })

  it('rejects PEA, 0x, ML-DSA implicit, and a mismatched implicit id before fetch', async () => {
    const cases: ReadonlyArray<{
      reason: NearAccountCreationRejectionReason
      input: Parameters<typeof submitNearAccountCreation>[0]
    }> = [
      {
        reason: 'private-execution-address',
        input: {
          kind: 'implicit',
          accountId: PEA,
          publicKeys: [PUBLIC_KEY],
          privateExecutionAddress: PEA
        }
      },
      {
        reason: 'evm-address',
        input: {
          kind: 'named',
          accountId: EVM_ADDRESS,
          publicKeys: [PUBLIC_KEY],
          privateExecutionAddress: null
        }
      },
      {
        reason: 'ml-dsa-implicit',
        input: {
          kind: 'implicit',
          accountId: IMPLICIT,
          publicKeys: [ML_DSA_PUBLIC_KEY],
          privateExecutionAddress: null
        }
      },
      {
        reason: 'implicit-key-mismatch',
        input: {
          kind: 'implicit',
          accountId: PEA,
          publicKeys: [PUBLIC_KEY],
          privateExecutionAddress: null
        }
      },
      {
        reason: 'named-account',
        input: {
          kind: 'named',
          accountId: IMPLICIT,
          publicKeys: [PUBLIC_KEY],
          privateExecutionAddress: null
        }
      },
      {
        reason: 'named-account',
        input: {
          kind: 'named',
          accountId: 'alice.near',
          publicKeys: [ML_DSA_PUBLIC_KEY],
          privateExecutionAddress: null
        }
      }
    ]
    for (const testCase of cases) {
      let fetched = false
      await assert.rejects(
        () =>
          submitNearAccountCreation({
            ...testCase.input,
            url: TEST_URL,
            fetchImpl: async url => {
              assertNotLive(String(url))
              fetched = true
              return successResponse(successBody)
            }
          }),
        (error: unknown) =>
          error instanceof NearAccountCreationRequestError && error.reason === testCase.reason
      )
      assert.equal(fetched, false, testCase.reason)
    }
  })

  it('accepts both echoed keys in either order', async () => {
    let body: unknown
    const created = await submitNearAccountCreation({
      kind: 'named',
      accountId: 'alice.near',
      publicKeys: [ML_DSA_PUBLIC_KEY, PUBLIC_KEY],
      privateExecutionAddress: null,
      url: TEST_URL,
      fetchImpl: async (url, init) => {
        assertNotLive(String(url))
        body = JSON.parse(String(init?.body))
        return successResponse({
          code: 0,
          data: {
            account_id: 'alice.near',
            new_public_keys: [ML_DSA_PUBLIC_KEY, PUBLIC_KEY],
            tx_hash: TRANSACTION_HASH,
            signer_id: SIGNER_ID
          }
        })
      }
    })
    assert.equal(created.publicKey, PUBLIC_KEY)
    assert.equal(created.transactionHash, TRANSACTION_HASH)
    assert.equal(created.signerId, SIGNER_ID)
    assert.deepEqual(body, {
      new_account_id: 'alice.near',
      new_public_keys: [PUBLIC_KEY, ML_DSA_PUBLIC_KEY]
    })
  })

  it('rejects an echoed key set that does not match the submission', async () => {
    const cases: ReadonlyArray<{
      submitted: readonly string[]
      data: Record<string, unknown>
    }> = [
      {
        submitted: [PUBLIC_KEY, ML_DSA_PUBLIC_KEY],
        data: { ...successBody.data, new_public_keys: [PUBLIC_KEY] }
      },
      {
        submitted: [PUBLIC_KEY],
        data: { ...successBody.data, new_public_keys: [PUBLIC_KEY, ML_DSA_PUBLIC_KEY] }
      },
      {
        submitted: [PUBLIC_KEY],
        data: { ...successBody.data, new_public_keys: [OTHER_PUBLIC_KEY] }
      },
      {
        submitted: [PUBLIC_KEY],
        data: {
          account_id: 'alice.near',
          public_key: PUBLIC_KEY,
          tx_hash: TRANSACTION_HASH,
          signer_id: SIGNER_ID
        }
      }
    ]
    for (const testCase of cases) {
      await assert.rejects(
        () =>
          submitNearAccountCreation({
            kind: 'named',
            accountId: 'alice.near',
            publicKeys: testCase.submitted,
            privateExecutionAddress: null,
            url: TEST_URL,
            fetchImpl: async url => {
              assertNotLive(String(url))
              return successResponse({ code: 0, data: testCase.data })
            }
          }),
        (error: unknown) => error instanceof NearAccountCreateInvalidResponseError
      )
    }
  })

  it('hides the server message when the create endpoint rejects the account', async () => {
    const serverMessage = 'invalid name alice.near'
    await assert.rejects(
      () =>
        submitNearAccountCreation({
          kind: 'named',
          accountId: 'alice.near',
          publicKeys: [PUBLIC_KEY],
          privateExecutionAddress: null,
          url: TEST_URL,
          fetchImpl: async url => {
            assertNotLive(String(url))
            return successResponse({ code: -400, message: serverMessage }, 400)
          }
        }),
      (error: unknown) => {
        assert.ok(error instanceof NearAccountCreateResponseError)
        assert.equal(error.message.includes(serverMessage), false)
        assert.equal(error.message.includes('alice'), false)
        return true
      }
    )
  })
})

describe('NEAR account creation orchestration', () => {
  it('treats an existing full-access key as success and does not POST', async () => {
    const named = createHarness({ view: async () => 'full-access' })
    const implicit = createHarness({ view: async () => 'full-access' })
    const namedResult = await named.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    const implicitResult = await implicit.controller.startImplicit(SCOPE)
    assert.deepEqual(namedResult, { status: 'created', accountId: 'alice.near' })
    assert.deepEqual(implicitResult, { status: 'created', accountId: IMPLICIT })
    assert.equal(named.fetchCalls.length, 0)
    assert.equal(implicit.fetchCalls.length, 0)
    const namedRecord = accessRecords(named.access).find(
      record => record.nearAccountId === 'alice.near'
    )
    const implicitRecord = accessRecords(implicit.access).find(
      record => record.nearAccountId === IMPLICIT
    )
    assert.equal(namedRecord !== undefined && namedRecord.addedAt > 0, true)
    assert.equal(implicitRecord !== undefined && implicitRecord.addedAt > 0, true)
    assert.equal(accessCatalog(named.access).primaries[0]?.publicKey, PUBLIC_KEY)
    const namedPin = pins(named.records).find(pin => pin.address === 'alice.near')
    const implicitPin = pins(implicit.records).find(pin => pin.address === IMPLICIT)
    assert.equal(namedPin?.pinned, true)
    assert.equal(namedPin?.implicitAddress, IMPLICIT)
    assert.deepEqual(namedPin?.accountIds, ['alice.near', IMPLICIT])
    assert.equal(implicitPin?.pinned, true)
    assert.equal(implicitPin?.implicitAddress, IMPLICIT)
    assert.deepEqual(implicitPin?.accountIds, [IMPLICIT])
    assert.equal(named.notifies, 1)
    assert.equal(implicit.notifies, 1)
  })

  it('does not POST when the named account exists without this key', async () => {
    const harness = createHarness({ view: async () => 'present' })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'taken' })
    assert.equal(harness.fetchCalls.length, 0)
    assert.equal(harness.records.snapshot()[NEAR_IDENTITY_PIN_STORAGE_KEY], undefined)
  })

  it('posts when a missing access key is an account that does not exist', async () => {
    const observation = await observeNearAccountAccess(
      {
        async getAccessKey() {
          return null
        },
        async getAccount() {
          return null
        }
      },
      'alice.near',
      PUBLIC_KEY
    )
    assert.equal(observation, 'missing-account')
    const harness = createHarness({ view: async () => observation })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.equal(result.status, 'timeout')
    assert.equal(harness.fetchCalls.length, 1)
  })

  it('does not POST when a missing access key belongs to an existing account', async () => {
    const observation = await observeNearAccountAccess(
      {
        async getAccessKey() {
          return null
        },
        async getAccount() {
          return {
            accountId: 'alice.near',
            amountRaw: '1',
            lockedRaw: '0',
            storageUsage: 1,
            codeHash: '11111111111111111111111111111111',
            blockHash: '11111111111111111111111111111111',
            blockHeight: 1
          }
        }
      },
      'alice.near',
      PUBLIC_KEY
    )
    assert.equal(observation, 'present')
    const harness = createHarness({ view: async () => observation })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'taken' })
    assert.equal(harness.fetchCalls.length, 0)
  })

  it('keeps a submitted intent while the account exists before its key is readable', async () => {
    let views = 0
    let statusDuringPresent: { status: string; nearAccountId?: string } | null = null
    let readStatus: (() => Promise<{ status: string; nearAccountId?: string }>) | null = null
    const harness = createHarness({
      view: async () => {
        views += 1
        return views === 1 ? 'missing-account' : 'present'
      },
      async onSleep() {
        if (statusDuringPresent || !readStatus) return
        statusDuringPresent = await readStatus()
        const stored = harness.records.snapshot()[NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY] as {
          intents?: { phase?: string }[]
        }
        assert.equal(stored.intents?.length, 1)
        assert.equal(stored.intents?.[0]?.phase, 'submitted')
      }
    })
    readStatus = () => harness.controller.status(SCOPE)
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(statusDuringPresent, { status: 'confirming', nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'timeout' })
    assert.equal(harness.fetchCalls.length, 1)
    assert.equal(harness.sleeps.length > 1, true)
    assert.equal(harness.records.snapshot()[NEAR_IDENTITY_PIN_STORAGE_KEY], undefined)
  })

  it('commits after a submitted account is visible but its key arrives later', async () => {
    let views = 0
    const harness = createHarness({
      view: async () => {
        views += 1
        if (views === 1) return 'missing-account'
        return views === 2 ? 'present' : 'full-access'
      }
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'created', accountId: 'alice.near' })
    assert.equal(harness.fetchCalls.length, 1)
    assert.deepEqual(harness.sleeps, [NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS])
    assert.equal(
      pins(harness.records).some(pin => pin.address === 'alice.near'),
      true
    )
  })

  it('commits an existing full-access key from check without an intent or POST', async () => {
    const harness = createHarness({ view: async () => 'full-access' })
    const first = await harness.controller.check({ ...SCOPE, nearAccountId: 'alice.near' })
    const second = await harness.controller.check({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(first, { status: 'created', accountId: 'alice.near' })
    assert.deepEqual(second, { status: 'created', accountId: 'alice.near' })
    assert.equal(harness.fetchCalls.length, 0)
    assert.equal(
      pins(harness.records).some(pin => pin.address === 'alice.near'),
      true
    )
    assert.deepEqual(await harness.controller.status(SCOPE), { status: 'idle' })
  })

  it('reports a different existing account as taken from check and does not POST', async () => {
    const harness = createHarness({ view: async () => 'present' })
    const result = await harness.controller.check({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'taken' })
    assert.equal(harness.fetchCalls.length, 0)
    assert.equal(harness.records.snapshot()[NEAR_IDENTITY_PIN_STORAGE_KEY], undefined)
  })

  it('posts once, then polls until the same key is full access', async () => {
    let views = 0
    let storedIntent: unknown
    const harness = createHarness({
      view: async () => {
        views += 1
        if (views === 2)
          storedIntent = harness.records.snapshot()[NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY]
        return views < 3 ? 'missing-account' : 'full-access'
      }
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'created', accountId: 'alice.near' })
    assert.equal(harness.fetchCalls.length, 1)
    assert.deepEqual(harness.fetchCalls[0].body, {
      new_account_id: 'alice.near',
      new_public_keys: [PUBLIC_KEY]
    })
    assert.deepEqual(harness.sleeps, [NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS])
    const serialized = JSON.stringify(storedIntent)
    assert.equal(serialized.includes(PUBLIC_KEY), true)
    assert.equal(serialized.includes('mnemonic'), false)
    assert.equal(serialized.includes('privateKey'), false)
    assert.equal(serialized.includes('seed'), false)
  })

  it('returns created when status commits during confirmation', async () => {
    let ready = false
    const harness = createHarness({
      view: async () => (ready ? 'full-access' : 'missing-account'),
      async onSleep() {
        ready = true
        const status = await harness.controller.status(SCOPE)
        assert.deepEqual(status, { status: 'created', accountId: 'alice.near' })
      }
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'created', accountId: 'alice.near' })
    assert.equal(harness.fetchCalls.length, 1)
  })

  it('posts both keys once and commits only when every key is full access', async () => {
    let views = 0
    const harness = createHarness({
      material: bothKeysMaterial(),
      view: async () => {
        views += 1
        if (views <= 2) return 'missing-account'
        if (views === 3) return 'full-access'
        if (views === 4) return 'present'
        return 'full-access'
      }
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'created', accountId: 'alice.near' })
    assert.equal(harness.fetchCalls.length, 1)
    assert.deepEqual(harness.fetchCalls[0]?.body, {
      new_account_id: 'alice.near',
      new_public_keys: [PUBLIC_KEY, ML_DSA_PUBLIC_KEY]
    })
    assert.deepEqual(harness.sleeps, [NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS])
    const saved = accessRecords(harness.access).filter(
      record => record.nearAccountId === 'alice.near'
    )
    assert.deepEqual(
      saved.map(record => record.publicKey),
      [PUBLIC_KEY, ML_DSA_PUBLIC_KEY]
    )
    assert.equal(accessCatalog(harness.access).primaries[0]?.publicKey, ML_DSA_PUBLIC_KEY)
  })

  it('does not POST when the account exists but only one submitted key is full access', async () => {
    const harness = createHarness({
      material: bothKeysMaterial(),
      view: async publicKey => (publicKey === PUBLIC_KEY ? 'full-access' : 'present')
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'taken' })
    assert.equal(harness.fetchCalls.length, 0)
  })

  it('confirms a stored single-key intent without posting the second key', async () => {
    const harness = createHarness({
      material: bothKeysMaterial(),
      view: async () => 'full-access'
    })
    await harness.records.set(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY, {
      version: 1,
      intents: [
        {
          version: 1,
          network: 'mainnet',
          walletId: SCOPE.walletId,
          accountId: SCOPE.accountId,
          kind: 'named',
          nearAccountId: 'alice.near',
          publicKey: PUBLIC_KEY,
          scheme: 'ed25519',
          implicitAddress: IMPLICIT,
          signer: { kind: 'account' },
          phase: 'submitted',
          transactionHash: TRANSACTION_HASH,
          signerId: SIGNER_ID,
          startedAt: 1_700_000_000_000,
          submittedAt: 1_700_000_000_000
        }
      ]
    })
    const result = await harness.controller.status(SCOPE)
    assert.deepEqual(result, { status: 'created', accountId: 'alice.near' })
    assert.equal(harness.fetchCalls.length, 0)
    const saved = accessRecords(harness.access)
    assert.deepEqual(
      saved.map(record => record.publicKey),
      [PUBLIC_KEY]
    )
  })

  it('does not replace a submitted single-key create with both keys', async () => {
    const harness = createHarness({
      material: bothKeysMaterial(),
      view: async () => 'missing-account'
    })
    await harness.records.set(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY, {
      version: 1,
      intents: [
        {
          version: 1,
          network: 'mainnet',
          walletId: SCOPE.walletId,
          accountId: SCOPE.accountId,
          kind: 'named',
          nearAccountId: 'alice.near',
          publicKey: ML_DSA_PUBLIC_KEY,
          scheme: 'ml-dsa-65',
          implicitAddress: IMPLICIT,
          signer: { kind: 'wallet-seed', accountIndex: 0 },
          phase: 'submitted',
          transactionHash: TRANSACTION_HASH,
          signerId: SIGNER_ID,
          startedAt: 1_700_000_000_000,
          submittedAt: 1_700_000_000_000
        }
      ]
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'unsupported' })
    assert.equal(harness.fetchCalls.length, 0)
  })

  it('stops polling when the create transaction fails', async () => {
    const harness = createHarness({
      view: async () => 'missing-account',
      transactionStatus: async () => 'failed'
    })
    const result = await harness.controller.startImplicit(SCOPE)
    assert.deepEqual(result, { status: 'unavailable' })
    assert.equal(harness.fetchCalls.length, 1)
    assert.deepEqual(harness.sleeps, [])
    assert.equal(harness.records.snapshot()[NEAR_IDENTITY_PIN_STORAGE_KEY], undefined)
    assert.deepEqual(harness.diagnostics, ['near-account-create:unavailable'])
  })

  it('does not POST an implicit ML-DSA key or a private execution address', async () => {
    const mlDsa = createHarness({
      material: {
        accountIndex: 0,
        implicitAddress: IMPLICIT,
        privateExecutionAddress: null,
        keys: [
          {
            scheme: 'ml-dsa-65',
            publicKey: ML_DSA_PUBLIC_KEY,
            signer: { kind: 'wallet-seed', accountIndex: 0 }
          }
        ]
      }
    })
    const pea = createHarness({ material: ed25519Material(IMPLICIT) })
    const mlDsaResult = await mlDsa.controller.startImplicit(SCOPE)
    const peaResult = await pea.controller.startImplicit(SCOPE)
    assert.deepEqual(mlDsaResult, { status: 'invalid', reason: 'ml-dsa-implicit' })
    assert.deepEqual(peaResult, { status: 'invalid', reason: 'private-execution-address' })
    assert.equal(mlDsa.fetchCalls.length, 0)
    assert.equal(pea.fetchCalls.length, 0)
    assert.equal(mlDsa.records.snapshot()[NEAR_IDENTITY_PIN_STORAGE_KEY], undefined)
    assert.equal(pea.records.snapshot()[NEAR_IDENTITY_PIN_STORAGE_KEY], undefined)
    assert.deepEqual(mlDsa.diagnostics, ['near-account-create:failed'])
  })

  it('keeps the pinned identity unchanged when implicit creation fails', async () => {
    const harness = createHarness({ view: async () => 'present' })
    const result = await harness.controller.startImplicit(SCOPE)
    assert.deepEqual(result, { status: 'taken' })
    assert.equal(harness.fetchCalls.length, 0)
    assert.equal(harness.notifies, 0)
    assert.equal(harness.records.snapshot()[NEAR_IDENTITY_PIN_STORAGE_KEY], undefined)
    assert.deepEqual(harness.diagnostics, ['near-account-create:taken'])
  })
})

describe('NEAR pinned identity refresh', () => {
  it('refreshes the wallet catalog after creation and leaves other results unchanged', async () => {
    let refreshes = 0
    const refresh = async () => {
      refreshes += 1
    }
    const created = await refreshPinnedNearIdentityAfterCreation(
      { status: 'created', accountId: 'alice.near' },
      refresh
    )
    assert.deepEqual(created, { status: 'created', accountId: 'alice.near' })
    assert.equal(refreshes, 1)

    const taken = await refreshPinnedNearIdentityAfterCreation({ status: 'taken' }, refresh)
    assert.deepEqual(taken, { status: 'taken' })
    assert.equal(refreshes, 1)

    const failedRefresh = await refreshPinnedNearIdentityAfterCreation(
      { status: 'created', accountId: 'alice.near' },
      async () => {
        throw new Error('metadata sync failed')
      }
    )
    assert.deepEqual(failedRefresh, { status: 'created', accountId: 'alice.near' })
    assert.equal(refreshes, 1)
  })
})

describe('NEAR account creation messages and key selection', () => {
  it('accepts the popup fields and rejects a public key or mnemonic', () => {
    const message = {
      type: 'NEAR_NAMED_ACCOUNT_CREATE',
      walletId: 'wallet-1',
      accountId: 'account-1',
      nearAccountId: 'alice.near'
    }
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(message), message)
    assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...message, publicKey: PUBLIC_KEY }))
    assert.throws(() =>
      parseTrustedExtensionRuntimeMessage({ ...message, mnemonic: 'abandon abandon' })
    )

    const name = {
      type: 'NEAR_NAMED_ACCOUNT_NAME_AVAILABLE',
      nearAccountId: 'alice.near'
    }
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(name), name)
    assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...name, walletId: 'wallet-1' }))

    const phrase = {
      type: 'NEAR_IMPORT_ACCOUNT_DISCOVER_PHRASE',
      mnemonic: 'alpha '.repeat(12).trim(),
      wordCount: 12
    }
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(phrase), phrase)
    assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...phrase, walletId: 'wallet-1' }))
    assert.throws(() =>
      parseTrustedExtensionRuntimeMessage({ type: phrase.type, mnemonic: phrase.mnemonic })
    )
  })

  it('uses a stored ML-DSA key for named creation and ed25519 for implicit creation', () => {
    const snapshot = {
      keyDomains: [{ id: 'wallet-1', source: { kind: 'software' } }],
      accounts: [{ id: 'account-1', keyDomainId: 'wallet-1', accountIndex: 0 }],
      chainAccounts: [
        {
          id: 'chain-1',
          scope: { keyDomainId: 'wallet-1', accountId: 'account-1', chainId: 'near:mainnet' }
        }
      ],
      addresses: [
        {
          chainAccountId: 'chain-1',
          scheme: 'near',
          value: IMPLICIT,
          derivation: { scheme: 'slip10', path: "m/44'/397'/0'" }
        }
      ]
    }
    const records = [
      {
        walletId: 'wallet-1',
        accountId: 'account-1',
        chainId: 'near:mainnet' as const,
        nearAccountId: IMPLICIT,
        scheme: 'ml-dsa-65' as const,
        publicKey: ML_DSA_PUBLIC_KEY,
        publicKeyHash: 'ml-dsa-65-hash:placeholder',
        signer: { kind: 'wallet-seed' as const, accountIndex: 0 }
      }
    ]
    assert.throws(
      () =>
        selectNearAccountCreationKey({
          snapshot: { ...snapshot, keyDomains: [{ id: 'wallet-1', source: { kind: 'hardware' } }] },
          ...SCOPE,
          kind: 'named',
          records: [],
          privateExecutionAddress: null
        }),
      (error: unknown) => error instanceof Error && error.message === 'unsupported'
    )
    assert.throws(
      () =>
        selectNearAccountCreationKey({
          snapshot: {
            ...snapshot,
            accounts: [{ id: 'account-1', keyDomainId: 'wallet-1', accountIndex: 1 }]
          },
          ...SCOPE,
          kind: 'implicit',
          records: [],
          privateExecutionAddress: null
        }),
      (error: unknown) => error instanceof Error && error.message === 'unsupported'
    )
    const named = selectNearAccountCreationKey({
      snapshot,
      ...SCOPE,
      kind: 'named',
      records,
      privateExecutionAddress: null
    })
    const implicit = selectNearAccountCreationKey({
      snapshot,
      ...SCOPE,
      kind: 'implicit',
      records,
      privateExecutionAddress: PEA
    })
    assert.deepEqual(
      named.keys.map(key => key.scheme),
      ['ed25519', 'ml-dsa-65']
    )
    assert.equal(named.keys[0]?.publicKey, PUBLIC_KEY)
    assert.equal(named.keys[1]?.publicKey, ML_DSA_PUBLIC_KEY)
    assert.deepEqual(named.keys[1]?.signer, { kind: 'wallet-seed', accountIndex: 0 })
    assert.equal(named.accountIndex, 0)
    assert.deepEqual(implicit.keys, [
      { scheme: 'ed25519', publicKey: PUBLIC_KEY, signer: { kind: 'account' } }
    ])
    assert.equal(implicit.privateExecutionAddress, PEA)

    const later = selectNearAccountCreationKey({
      snapshot: {
        ...snapshot,
        accounts: [{ id: 'account-1', keyDomainId: 'wallet-1', accountIndex: 2 }]
      },
      ...SCOPE,
      kind: 'named',
      records: [{ ...records[0], signer: { kind: 'wallet-seed' as const, accountIndex: 2 } }],
      privateExecutionAddress: null
    })
    assert.equal(later.accountIndex, 2)
    assert.deepEqual(
      later.keys.map(key => key.scheme),
      ['ed25519', 'ml-dsa-65']
    )
    assert.deepEqual(later.keys[1]?.signer, { kind: 'wallet-seed', accountIndex: 2 })
    const ed25519Later = selectNearAccountCreationKey({
      snapshot: {
        ...snapshot,
        accounts: [{ id: 'account-1', keyDomainId: 'wallet-1', accountIndex: 2 }]
      },
      ...SCOPE,
      kind: 'named',
      records: [],
      privateExecutionAddress: null
    })
    assert.deepEqual(
      ed25519Later.keys.map(key => key.scheme),
      ['ed25519']
    )
    assert.equal(ed25519Later.accountIndex, 2)
    assert.throws(
      () =>
        selectNearAccountCreationKey({
          snapshot: {
            ...snapshot,
            accounts: [{ id: 'account-1', keyDomainId: 'wallet-1', accountIndex: 2 }]
          },
          ...SCOPE,
          kind: 'named',
          records,
          privateExecutionAddress: null
        }),
      (error: unknown) => error instanceof Error && error.message === 'unavailable'
    )
  })

  it('creates a named account at a later index and keeps implicit creation on index 0', async () => {
    let views = 0
    const named = createHarness({
      material: bothKeysMaterial(2),
      view: async () => {
        views += 1
        return views <= 2 ? 'missing-account' : 'full-access'
      }
    })
    const created = await named.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(created, { status: 'created', accountId: 'alice.near' })
    assert.equal(named.fetchCalls.length, 1)
    assert.deepEqual(named.fetchCalls[0]?.body, {
      new_account_id: 'alice.near',
      new_public_keys: [PUBLIC_KEY, ML_DSA_PUBLIC_KEY]
    })
    assert.equal(JSON.stringify(named.access.snapshot()).includes('"accountIndex":2'), true)
    const implicit = createHarness({
      material: { ...ed25519Material(), accountIndex: 2 }
    })
    const refused = await implicit.controller.startImplicit(SCOPE)
    assert.deepEqual(refused, { status: 'unsupported' })
    assert.equal(implicit.fetchCalls.length, 0)
  })
})

function accessCatalog(storage: { snapshot(): unknown }): {
  records: { nearAccountId: string; publicKey: string; addedAt: number | null }[]
  primaries: { publicKey: string }[]
} {
  const snapshot = storage.snapshot() as Record<string, unknown>
  return snapshot[NEAR_FULL_ACCESS_KEYS_STORAGE_KEY] as {
    records: { nearAccountId: string; publicKey: string; addedAt: number | null }[]
    primaries: { publicKey: string }[]
  }
}

function accessRecords(storage: { snapshot(): unknown }) {
  return accessCatalog(storage).records
}

function pins(storage: { snapshot(): Record<string, unknown> }) {
  const catalog = storage.snapshot()[NEAR_IDENTITY_PIN_STORAGE_KEY] as
    | {
        pins: {
          address: string
          implicitAddress: string | null
          accountIds: string[]
          pinned: true
        }[]
      }
    | undefined
  return catalog?.pins ?? []
}

function createHarness(input: {
  view?: (publicKey: string) => Promise<NearAccountAccessObservation>
  transactionStatus?: NearAccountCreationChain['transactionStatus']
  material?: NearAccountCreationKeyMaterial
  network?: string
  onSleep?: () => Promise<void>
}) {
  const records = memoryRecordStorage()
  const access = memoryAccessStorage()
  const lock = queueLock()
  const fetchCalls: { url: string; body: unknown }[] = []
  const sleeps: number[] = []
  const diagnostics: NearAccountCreationDiagnosticStage[] = []
  let now = 1_700_000_000_000
  let notifies = 0
  const controller = createNearAccountCreationController({
    now: () => now,
    async sleep(ms, signal) {
      sleeps.push(ms)
      await input.onSleep?.()
      now += ms
      if (signal.aborted) return
    },
    async network() {
      return input.network ?? 'mainnet'
    },
    async loadKey() {
      return input.material ?? ed25519Material()
    },
    chain: {
      viewAccessKey: async (_accountId, publicKey) =>
        input.view?.(publicKey) ?? Promise.resolve('missing-account'),
      transactionStatus: input.transactionStatus ?? (async () => 'confirming')
    },
    submit: request =>
      submitNearAccountCreation({
        ...request,
        url: TEST_URL,
        fetchImpl: async (url, init) => {
          assertNotLive(String(url))
          fetchCalls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
          return successResponse({
            code: 0,
            data: {
              account_id: request.accountId,
              new_public_keys: request.publicKeys,
              tx_hash: TRANSACTION_HASH,
              signer_id: SIGNER_ID
            }
          })
        }
      }),
    intents: createNearAccountCreationIntentStore(records, lock),
    keys: createNearAccessKeyStore(access, lock),
    pins: createNearIdentityPinStore(records, lock),
    async notifyAccountsChanged() {
      notifies += 1
    },
    recordDiagnostic(stage) {
      diagnostics.push(stage)
    }
  })
  return {
    controller,
    fetchCalls,
    sleeps,
    diagnostics,
    records,
    access,
    get notifies() {
      return notifies
    }
  }
}
