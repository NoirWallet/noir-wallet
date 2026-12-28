import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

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
  NearAccountCreateInvalidResponseError,
  NearAccountCreateResponseError,
  NearAccountCreateUnavailableError,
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
  NEAR_CHAIN_OPEN_RECEIPT_SESSION_KEY,
  createNearChainOpener,
  type NearChainOpenKeys
} from '../../../../src/background/near/near-chain-open.ts'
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
const TRANSACTION_HASH = '6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const SIGNER_ID = 'jakitest.near'
const SCOPE = { walletId: 'wallet-1', accountId: 'account-1' }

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
  it('posts named and implicit accounts to the selected Noir service', async () => {
    const calls: { url: string; timeoutMs?: number; body: unknown }[] = []
    const named = await submitNearAccountCreation(
      {
        kind: 'named',
        accountId: 'alice.near',
        publicKeys: [PUBLIC_KEY],
        privateExecutionAddress: PEA
      },
      async (url, init) => {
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
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
        return successResponse(implicitBody)
      }
    })
    assert.equal(named.accountId, 'alice.near')
    assert.equal(implicit.accountId, IMPLICIT)
    assert.equal(calls[0].timeoutMs, 60_000)
    assert.deepEqual(calls[0].body, {
      new_account_id: 'alice.near',
      new_public_keys: [PUBLIC_KEY]
    })
    assert.deepEqual(calls[1].body, { new_account_id: IMPLICIT, new_public_keys: [PUBLIC_KEY] })
    for (const call of calls) {
      assert.equal(call.url, `${__SERVICE_CONFIG__.noirApiUrl}/v1/near/accounts/create`)
    }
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
            fetchImpl: async () => {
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
      fetchImpl: async (_url, init) => {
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
            fetchImpl: async () => successResponse({ code: 0, data: testCase.data })
          }),
        (error: unknown) => error instanceof NearAccountCreateInvalidResponseError
      )
    }
  })

  it('keeps the server message when the create endpoint rejects the account', async () => {
    const serverMessage = 'invalid ed25519 public key'
    await assert.rejects(
      () =>
        submitNearAccountCreation({
          kind: 'named',
          accountId: 'alice.near',
          publicKeys: [PUBLIC_KEY],
          privateExecutionAddress: null,
          fetchImpl: async () => successResponse({ code: -400, message: serverMessage }, 400)
        }),
      (error: unknown) => {
        assert.ok(error instanceof NearAccountCreateResponseError)
        assert.equal(error.serverMessage, serverMessage)
        assert.equal(error.message.includes(serverMessage), false)
        return true
      }
    )
  })

  it('keeps the rate-limit message when create returns HTTP 429', async () => {
    const serverMessage = 'Per-minute request limit exceeded'
    await assert.rejects(
      () =>
        submitNearAccountCreation({
          kind: 'named',
          accountId: 'alice.near',
          publicKeys: [PUBLIC_KEY],
          privateExecutionAddress: null,
          fetchImpl: async () =>
            successResponse(
              {
                code: 429,
                message: serverMessage,
                time_stamp: 1798459219216
              },
              429
            )
        }),
      (error: unknown) => {
        assert.ok(error instanceof NearAccountCreateUnavailableError)
        assert.equal(error.serverMessage, serverMessage)
        assert.equal(error.message.includes(serverMessage), false)
        return true
      }
    )
  })

  it('keeps a non-zero HTTP 200 create message and ignores extra fields', async () => {
    const serverMessage = 'invalid ed25519 public key'
    await assert.rejects(
      () =>
        submitNearAccountCreation({
          kind: 'named',
          accountId: 'alice.near',
          publicKeys: [PUBLIC_KEY],
          privateExecutionAddress: null,
          fetchImpl: async () =>
            successResponse({
              code: -400,
              message: `  ${serverMessage}  `,
              time_stamp: 1798459219216
            })
        }),
      (error: unknown) => {
        assert.ok(error instanceof NearAccountCreateResponseError)
        assert.equal(error.httpStatus, 200)
        assert.equal(error.serverMessage, serverMessage)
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

  it('returns confirming from status during confirmation and created after it commits', async () => {
    let ready = false
    let statusDuringPoll: { status: string; nearAccountId?: string; accountId?: string } | null =
      null
    const harness = createHarness({
      view: async () => (ready ? 'full-access' : 'missing-account'),
      async onSleep() {
        ready = true
        statusDuringPoll = await harness.controller.status(SCOPE)
      }
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(statusDuringPoll, { status: 'confirming', nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'created', accountId: 'alice.near' })
    assert.deepEqual(await harness.controller.status(SCOPE), {
      status: 'created',
      accountId: 'alice.near'
    })
    assert.equal(harness.fetchCalls.length, 1)
  })

  it('does not read keys from status while confirmation is still polling', async () => {
    let views = 0
    let statusDuringPoll: { status: string; nearAccountId?: string } | null = null
    const harness = createHarness({
      view: async () => {
        views += 1
        return 'missing-account'
      },
      transactionStatus: async () => 'confirming',
      async onSleep() {
        if (statusDuringPoll) return
        const before = views
        statusDuringPoll = await harness.controller.status(SCOPE)
        assert.equal(views, before)
      }
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(statusDuringPoll, { status: 'confirming', nearAccountId: 'alice.near' })
    assert.equal(result.status, 'timeout')
    assert.equal(harness.fetchCalls.length, 1)
  })

  it('remembers a committed name for status and forgets it before the next create posts', async () => {
    let views = 0
    let statusBeforeSecondPost: { status: string; accountId?: string } | null = null
    const harness = createHarness({
      view: async () => {
        views += 1
        if (views === 1) return 'missing-account'
        if (views === 2) return 'full-access'
        statusBeforeSecondPost ??= await harness.controller.status(SCOPE)
        return views === 3 ? 'missing-account' : 'full-access'
      }
    })
    const first = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(first, { status: 'created', accountId: 'alice.near' })
    assert.deepEqual(await harness.controller.status(SCOPE), {
      status: 'created',
      accountId: 'alice.near'
    })
    const postsBeforeSecond = harness.fetchCalls.length
    const second = await harness.controller.create({ ...SCOPE, nearAccountId: 'bob.near' })
    assert.equal(statusBeforeSecondPost?.status === 'created', false)
    assert.equal(harness.fetchCalls.length, postsBeforeSecond + 1)
    assert.deepEqual(second, { status: 'created', accountId: 'bob.near' })
  })

  it('waits on a missing account without reading its keys, then commits full access', async () => {
    let accountViews = 0
    let keyReads = 0
    const harness = createHarness({
      viewAccount: async () => {
        accountViews += 1
        if (accountViews < 3) {
          assert.equal(keyReads, 0)
          return 'missing-account'
        }
        return 'present'
      },
      view: async () => {
        keyReads += 1
        assert.equal(accountViews, 3)
        return 'full-access'
      }
    })
    const result = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(result, { status: 'created', accountId: 'alice.near' })
    assert.equal(harness.fetchCalls.length, 1)
    assert.equal(keyReads, 1)
    assert.deepEqual(harness.sleeps, [NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS])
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
    const pending = await harness.controller.status(SCOPE)
    assert.deepEqual(pending, { status: 'confirming', nearAccountId: 'alice.near' })
    assert.equal(harness.fetchCalls.length, 0)
    assert.equal(harness.access.snapshot()[NEAR_FULL_ACCESS_KEYS_STORAGE_KEY], undefined)
    await harness.controller.resume()
    await new Promise(resolve => setTimeout(resolve, 0))
    const saved = accessRecords(harness.access)
    assert.deepEqual(
      saved.map(record => record.publicKey),
      [PUBLIC_KEY]
    )
    assert.equal(harness.fetchCalls.length, 0)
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

  it('returns the create API message and retries after HTTP 429', async () => {
    const serverMessage = 'Per-minute request limit exceeded'
    let posts = 0
    const harness = createHarness({
      view: async () => (posts >= 2 ? 'full-access' : 'missing-account'),
      createResponse: () => {
        posts += 1
        if (posts === 1) {
          return successResponse(
            {
              code: 429,
              message: serverMessage,
              time_stamp: 1798459219216
            },
            429
          )
        }
        return successResponse({
          code: 0,
          data: {
            account_id: 'alice.near',
            new_public_keys: [PUBLIC_KEY],
            tx_hash: TRANSACTION_HASH,
            signer_id: SIGNER_ID
          }
        })
      }
    })
    const limited = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(limited, { status: 'unavailable', message: serverMessage })
    const stored = harness.records.snapshot()[NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY] as {
      intents?: readonly { phase?: string }[]
    }
    assert.equal(stored.intents?.[0]?.phase === 'rejected', false)
    const retried = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.equal(retried.status === 'created' || retried.status === 'confirming', true)
    assert.equal(harness.fetchCalls.length, 2)
  })

  it('returns the create API message when HTTP 400 rejects a named create', async () => {
    const serverMessage = 'invalid ed25519 public key'
    const harness = createHarness({
      view: async () => 'missing-account',
      createResponse: () => successResponse({ code: -400, message: serverMessage }, 400)
    })
    const rejected = await harness.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(rejected, { status: 'rejected', message: serverMessage })
  })

  it('posts again after a rejected implicit create when the account is still missing', async () => {
    let views = 0
    const harness = createHarness({
      view: async () => {
        views += 1
        return views < 3 ? 'missing-account' : 'full-access'
      }
    })
    await harness.records.set(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY, {
      version: 1,
      intents: [
        {
          version: 1,
          network: 'mainnet',
          walletId: SCOPE.walletId,
          accountId: SCOPE.accountId,
          kind: 'implicit',
          nearAccountId: IMPLICIT,
          publicKey: PUBLIC_KEY,
          scheme: 'ed25519',
          implicitAddress: IMPLICIT,
          signer: { kind: 'account' },
          phase: 'rejected',
          transactionHash: null,
          signerId: null,
          startedAt: 1_700_000_000_000,
          submittedAt: null
        }
      ]
    })
    const created = await harness.controller.startImplicit(SCOPE)
    assert.deepEqual(created, { status: 'created', accountId: IMPLICIT })
    assert.equal(harness.fetchCalls.length, 1)
    assert.deepEqual(harness.fetchCalls[0]?.body, {
      new_account_id: IMPLICIT,
      new_public_keys: [PUBLIC_KEY]
    })

    const named = createHarness({ view: async () => 'missing-account' })
    await named.records.set(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY, {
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
          phase: 'rejected',
          transactionHash: null,
          signerId: null,
          startedAt: 1_700_000_000_000,
          submittedAt: null
        }
      ]
    })
    const rejected = await named.controller.create({ ...SCOPE, nearAccountId: 'alice.near' })
    assert.deepEqual(rejected, { status: 'rejected' })
    assert.equal(named.fetchCalls.length, 0)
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

    const implicit = {
      type: 'NEAR_IMPLICIT_ACCOUNT_CREATE',
      walletId: 'wallet-1',
      accountId: 'account-1'
    }
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(implicit), implicit)
    assert.throws(() =>
      parseTrustedExtensionRuntimeMessage({ ...implicit, nearAccountId: IMPLICIT })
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

    const openPhrase = {
      type: 'NEAR_CHAIN_OPEN_PHRASE',
      mnemonic: 'alpha '.repeat(12).trim(),
      kind: 'named',
      accountId: 'alice.near'
    }
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(openPhrase), openPhrase)
    assert.deepEqual(parseTrustedExtensionRuntimeMessage({ ...openPhrase, kind: 'implicit' }), {
      ...openPhrase,
      kind: 'implicit'
    })
    assert.throws(() =>
      parseTrustedExtensionRuntimeMessage({ ...openPhrase, publicKey: PUBLIC_KEY })
    )
    assert.throws(() =>
      parseTrustedExtensionRuntimeMessage({ ...openPhrase, privateKey: 'secret' })
    )
    const abort = { type: 'NEAR_CHAIN_OPEN_ABORT' }
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(abort), abort)
    assert.throws(() =>
      parseTrustedExtensionRuntimeMessage({ ...abort, mnemonic: openPhrase.mnemonic })
    )
    const dropMlDsa = {
      type: 'NEAR_NAMED_ML_DSA_DELETE',
      walletId: 'wallet-1',
      accountId: 'account-1'
    }
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(dropMlDsa), dropMlDsa)
    assert.throws(() =>
      parseTrustedExtensionRuntimeMessage({ ...dropMlDsa, publicKey: PUBLIC_KEY })
    )
    const openAccount = {
      type: 'NEAR_CHAIN_OPEN_ACCOUNT',
      walletId: 'wallet-1',
      derivationIndex: 0,
      kind: 'implicit',
      nearAccountId: IMPLICIT,
      wordCount: 12
    }
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(openAccount), openAccount)
    assert.throws(() =>
      parseTrustedExtensionRuntimeMessage({ ...openAccount, mnemonic: 'abandon abandon' })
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
    const laterImplicit = selectNearAccountCreationKey({
      snapshot: {
        ...snapshot,
        accounts: [{ id: 'account-1', keyDomainId: 'wallet-1', accountIndex: 1 }]
      },
      ...SCOPE,
      kind: 'implicit',
      records: [],
      privateExecutionAddress: null
    })
    assert.equal(laterImplicit.accountIndex, 1)
    assert.deepEqual(laterImplicit.keys, [
      { scheme: 'ed25519', publicKey: PUBLIC_KEY, signer: { kind: 'account' } }
    ])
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

  it('creates a named account and an explicit implicit account at a later index', async () => {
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
    let implicitViews = 0
    const implicit = createHarness({
      material: { ...ed25519Material(), accountIndex: 2 },
      view: async () => {
        implicitViews += 1
        return implicitViews === 1 ? 'missing-account' : 'full-access'
      }
    })
    const createdImplicit = await implicit.controller.startImplicit(SCOPE)
    assert.deepEqual(createdImplicit, { status: 'created', accountId: IMPLICIT })
    assert.equal(implicit.fetchCalls.length, 1)
    assert.equal(implicit.fetchCalls[0]?.body.new_account_id, IMPLICIT)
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
  viewAccount?: (accountId: string) => Promise<'missing-account' | 'present' | 'unknown'>
  transactionStatus?: NearAccountCreationChain['transactionStatus']
  material?: NearAccountCreationKeyMaterial
  network?: string
  onSleep?: () => Promise<void>
  createResponse?: (request: { accountId: string; publicKeys: readonly string[] }) => Response
}) {
  const records = memoryRecordStorage()
  const access = memoryAccessStorage()
  const lock = queueLock()
  const fetchCalls: { body: unknown }[] = []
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
      ...(input.viewAccount
        ? {
            viewAccount: async (accountId: string) => input.viewAccount?.(accountId) ?? 'unknown'
          }
        : {}),
      viewAccessKey: async (_accountId, publicKey) =>
        input.view?.(publicKey) ?? Promise.resolve('missing-account'),
      transactionStatus: input.transactionStatus ?? (async () => 'confirming')
    },
    submit: request =>
      submitNearAccountCreation({
        ...request,
        fetchImpl: async (_url, init) => {
          fetchCalls.push({ body: JSON.parse(String(init?.body ?? '{}')) })
          if (input.createResponse) return input.createResponse(request)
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

describe('NEAR chain open before a local wallet', () => {
  const namedKeys: NearChainOpenKeys = {
    kind: 'named',
    accountId: 'alice.near',
    publicKeys: [PUBLIC_KEY],
    implicitAddress: IMPLICIT,
    privateExecutionAddress: null
  }

  it('posts when the account is missing and does not post when the keys already have full access', async () => {
    const missing = openHarness({
      view: calls => (calls === 1 ? 'missing-account' : 'full-access')
    })
    try {
      const created = await missing.opener.open(namedKeys)
      assert.deepEqual(created, { status: 'created', accountId: 'alice.near' })
      assert.equal(missing.fetchCalls.length, 1)
      assert.deepEqual(missing.fetchCalls[0]?.body, {
        new_account_id: 'alice.near',
        new_public_keys: [PUBLIC_KEY]
      })
      assert.equal(missing.receipt(), undefined)
      assert.deepEqual(missing.localWrites, [])
    } finally {
      missing.restore()
    }

    const ready = openHarness({ view: () => 'full-access' })
    try {
      const created = await ready.opener.open(namedKeys)
      assert.deepEqual(created, { status: 'created', accountId: 'alice.near' })
      assert.equal(ready.fetchCalls.length, 0)
      assert.equal(ready.receipt(), undefined)
      assert.deepEqual(ready.localWrites, [])
    } finally {
      ready.restore()
    }
  })

  it('writes no vault, intent, or pin when opening fails', async () => {
    const unknown = openHarness({ view: () => 'unknown' })
    try {
      const result = await unknown.opener.open(namedKeys)
      assert.deepEqual(result, { status: 'unavailable' })
      assert.equal(unknown.fetchCalls.length, 0)
      assert.equal(unknown.receipt(), undefined)
      assert.deepEqual(unknown.localWrites, [])
    } finally {
      unknown.restore()
    }

    const rejected = openHarness({
      view: () => 'missing-account',
      rejectSubmit: true
    })
    try {
      const result = await rejected.opener.open(namedKeys)
      assert.deepEqual(result, { status: 'rejected' })
      assert.equal(rejected.fetchCalls.length, 0)
      assert.equal(rejected.submitCalls, 1)
      assert.equal(rejected.receipt(), undefined)
      assert.deepEqual(rejected.localWrites, [])
    } finally {
      rejected.restore()
    }
  })

  it('keeps the create API message when chain open is rejected or rate limited', async () => {
    const rejectedMessage = 'invalid ed25519 public key'
    const limitedMessage = 'Per-minute request limit exceeded'
    const rejected = openHarness({
      view: () => 'missing-account',
      createResponse: () => successResponse({ code: -400, message: rejectedMessage }, 400)
    })
    try {
      const result = await rejected.opener.open(namedKeys)
      assert.deepEqual(result, { status: 'rejected', message: rejectedMessage })
      assert.equal(rejected.receipt(), undefined)
    } finally {
      rejected.restore()
    }

    const limited = openHarness({
      view: () => 'missing-account',
      createResponse: () =>
        successResponse(
          {
            code: 429,
            message: limitedMessage,
            time_stamp: 1798459219216
          },
          429
        )
    })
    try {
      const result = await limited.opener.open(namedKeys)
      assert.deepEqual(result, { status: 'unavailable', message: limitedMessage })
      assert.equal(limited.receipt(), undefined)
    } finally {
      limited.restore()
    }
  })

  it('stops the poll on abort and keeps the receipt so the same name does not post twice', async () => {
    let seen = 0
    const controller = new AbortController()
    const harness = openHarness({
      view: () => {
        seen += 1
        return seen >= 4 ? 'full-access' : 'missing-account'
      },
      onSleep(posts) {
        if (posts === 1) controller.abort()
      }
    })
    try {
      const abandoned = await harness.opener.open(namedKeys, controller.signal)
      assert.deepEqual(abandoned, { status: 'abandoned' })
      assert.equal(harness.fetchCalls.length, 1)
      assert.equal(harness.sleeps.length, 1)
      const receipt = harness.receipt()
      assert.equal(isRecord(receipt), true)
      if (!isRecord(receipt)) return
      assert.equal(receipt.accountId, 'alice.near')
      assert.deepEqual(receipt.publicKeys, [PUBLIC_KEY])
      assert.equal('mnemonic' in receipt, false)
      assert.deepEqual(Object.keys(receipt).sort(), [
        'accountId',
        'publicKeys',
        'signerId',
        'submittedAt',
        'transactionHash'
      ])
      assert.deepEqual(harness.localWrites, [])

      const created = await harness.opener.open(namedKeys)
      assert.deepEqual(created, { status: 'created', accountId: 'alice.near' })
      assert.equal(harness.fetchCalls.length, 1)
      assert.equal(harness.receipt(), undefined)
    } finally {
      harness.restore()
    }
  })

  it('posts again for a different account id', async () => {
    let resume = false
    const harness = openHarness({
      view: (_calls, accountId) =>
        resume && accountId === 'bob.near' ? 'full-access' : 'missing-account',
      onSleep(accountPosts) {
        if (accountPosts === 1) harness.abort?.()
        if (accountPosts === 2) resume = true
      }
    })
    const controller = new AbortController()
    harness.abort = () => controller.abort()
    try {
      const abandoned = await harness.opener.open(namedKeys, controller.signal)
      assert.deepEqual(abandoned, { status: 'abandoned' })
      const created = await harness.opener.open({ ...namedKeys, accountId: 'bob.near' })
      assert.deepEqual(created, { status: 'created', accountId: 'bob.near' })
      assert.deepEqual(
        harness.fetchCalls.map(call => call.body.new_account_id),
        ['alice.near', 'bob.near']
      )
      assert.deepEqual(harness.localWrites, [])
    } finally {
      harness.restore()
    }
  })
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function openHarness(input: {
  readonly view: (calls: number, accountId: string) => NearAccountAccessObservation
  readonly rejectSubmit?: boolean
  readonly onSleep?: (posts: number) => void
  readonly createResponse?: (request: {
    accountId: string
    publicKeys: readonly string[]
  }) => Response
}) {
  const localWrites: string[] = []
  const globalChrome = globalThis as { chrome?: unknown }
  const previousChrome = globalChrome.chrome
  globalChrome.chrome = {
    storage: {
      local: {
        async get() {
          return {}
        },
        async set(values: Record<string, unknown>) {
          localWrites.push(...Object.keys(values))
        }
      },
      session: {
        async get() {
          throw new Error('chain open must use the injected session')
        },
        async set() {
          throw new Error('chain open must use the injected session')
        },
        async remove() {
          throw new Error('chain open must use the injected session')
        }
      }
    }
  }
  const sessionData = new Map<string, unknown>()
  const fetchCalls: { body: { new_account_id?: string; new_public_keys?: readonly string[] } }[] =
    []
  const sleeps: number[] = []
  let now = 1_700_000_000_000
  let submitCalls = 0
  let calls = 0
  const opener = createNearChainOpener({
    now: () => now,
    async sleep(ms, signal) {
      sleeps.push(ms)
      input.onSleep?.(fetchCalls.length)
      now += ms
      if (signal.aborted) return
    },
    chain: {
      viewAccessKey: async accountId => {
        calls += 1
        return input.view(calls, accountId)
      },
      transactionStatus: async () => 'confirming'
    },
    submit: request => {
      submitCalls += 1
      if (input.rejectSubmit) return Promise.reject(new NearAccountCreateResponseError(400))
      return submitNearAccountCreation({
        ...request,
        fetchImpl: async (_url, init) => {
          fetchCalls.push({
            body: JSON.parse(String(init?.body ?? '{}')) as {
              new_account_id?: string
              new_public_keys?: readonly string[]
            }
          })
          if (input.createResponse) return input.createResponse(request)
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
      })
    },
    session: {
      async get(key) {
        if (
          key === NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY ||
          key === NEAR_IDENTITY_PIN_STORAGE_KEY
        ) {
          throw new Error('chain open read a local wallet record')
        }
        return sessionData.has(key) ? structuredClone(sessionData.get(key)) : undefined
      },
      async set(key, value) {
        if (
          key === NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY ||
          key === NEAR_IDENTITY_PIN_STORAGE_KEY
        ) {
          throw new Error('chain open wrote a local wallet record')
        }
        sessionData.set(key, structuredClone(value))
      },
      async remove(key) {
        sessionData.delete(key)
      }
    }
  })
  return {
    opener,
    fetchCalls,
    sleeps,
    localWrites,
    get submitCalls() {
      return submitCalls
    },
    receipt() {
      return sessionData.get(NEAR_CHAIN_OPEN_RECEIPT_SESSION_KEY)
    },
    abort: undefined as (() => void) | undefined,
    restore() {
      globalChrome.chrome = previousChrome
    }
  }
}
