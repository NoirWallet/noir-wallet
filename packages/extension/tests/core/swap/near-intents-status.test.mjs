import '../services/install-build-defines.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  NearIntentsStatusClient,
  nearIntentsTokenKey
} from '../../../src/services/swap/providers/near-intents/background/status/client.ts'
import { queryNearIntentsOrderStatus } from '../../../src/services/swap/providers/near-intents/background/status/index.ts'
import { nearIntentsSigningAccount } from '../../../src/services/swap/providers/near-intents/background/status/signing.ts'
import {
  NearIntentsUnsupportedWalletError,
  parseNearIntentsChallenge
} from '../../../src/services/clients/near-intents/status.ts'
import { FetchHttpError, FetchTimeoutError } from '../../../src/lib/fetch-utils.ts'

const now = Date.parse('2026-11-25T00:00:00Z')
const statement = 'Rhea 1Click Order Status Read Authorization v1'
const message = `${statement}\nNonce: 0123456789abcdef`
const scope = {
  endpoint: 'https://example.test/proxy/1click/v0',
  network: 'mainnet',
  walletId: 'wallet-1',
  accountId: 'account-1',
  viewer: { chainFamily: 'evm', walletAddress: `0x${'a'.repeat(40)}`, signingMode: 'public' }
}
const { viewer, ...account } = scope
const order = { depositAddress: 'depositAddress', depositMemo: '  memo +&=  ', viewer }
const challenge = {
  challengeId: 'challenge-id',
  signingMethod: 'personal_sign',
  expiresAt: new Date(now + 60_000).toISOString(),
  signingInput: { message }
}

function fixture() {
  const saved = new Map()
  const tokens = {
    read: async account => saved.get(nearIntentsTokenKey(account)) ?? null,
    write: async (account, token) => saved.set(nearIntentsTokenKey(account), token),
    invalidate: async (account, rejected) => {
      const key = nearIntentsTokenKey(account)
      if (saved.get(key) === rejected) saved.delete(key)
    }
  }
  let signatures = 0
  let requests = 0
  let rejectToken = null
  let failStatus = null
  let currentTime = now
  const request = async (url, init) => {
    if (url.pathname.endsWith('/challenge')) {
      assert.deepEqual(JSON.parse(init.body), {
        chainFamily: scope.viewer.chainFamily,
        walletAddress: scope.viewer.walletAddress
      })
      return { data: { ...challenge, expiresAt: new Date(currentTime + 60_000).toISOString() } }
    }
    if (url.pathname.endsWith('/verify')) {
      assert.deepEqual(JSON.parse(init.body), {
        challengeId: challenge.challengeId,
        proof: { signature: 'test-signature' }
      })
      return { data: { token: `token-${signatures}` } }
    }
    requests += 1
    assert.equal(url.pathname, '/proxy/1click/v0/status/owner')
    assert.equal(url.searchParams.get('depositAddress'), order.depositAddress)
    assert.equal(url.searchParams.get('depositMemo'), order.depositMemo)
    if (init.headers.Authorization === `Bearer ${rejectToken}`) throw new FetchHttpError(401, '')
    if (failStatus === 'timeout') throw new FetchTimeoutError(15_000)
    if (failStatus !== null) throw new FetchHttpError(failStatus, '')
    return { status: 'SUCCESS' }
  }

  const client = (locked = false) =>
    new NearIntentsStatusClient({
      tokens,
      now: () => currentTime,
      request,
      resolveSigner: async () =>
        locked
          ? null
          : async input => {
              assert.equal(input.message, message)
              signatures += 1
              return { signature: 'test-signature' }
            }
    })
  return {
    client,
    signatures: () => signatures,
    requests: () => requests,
    reject: token => {
      rejectToken = token
    },
    fail: status => {
      failStatus = status
    },
    advance: delay => {
      currentTime += delay
    }
  }
}

test('Near Intents order status reuses one proof across concurrent orders and starts locked with a stored token', async () => {
  const harness = fixture()
  const client = harness.client()
  const outcomes = await Promise.all(Array.from({ length: 4 }, () => client.query(scope, order)))
  assert.deepEqual(
    outcomes,
    Array.from({ length: 4 }, () => ({ status: 'SUCCESS' }))
  )
  assert.equal(harness.signatures(), 1)
  const locked = harness.client(true)
  assert.deepEqual(await locked.query(scope, order), { status: 'SUCCESS' })
  for (const other of [
    { ...scope, network: 'testnet' },
    { ...scope, walletId: 'wallet-2' },
    { ...scope, accountId: 'account-2' },
    { ...scope, endpoint: 'https://another.test/proxy/1click/v0' },
    { ...scope, viewer: { ...viewer, walletAddress: `0x${'b'.repeat(40)}` } }
  ])
    assert.equal(await locked.query(other, order), null)
  assert.equal(
    await queryNearIntentsOrderStatus({ ...account, order: { ...order, viewer: undefined } }),
    null
  )
  assert.equal(harness.signatures(), 1)
})

test('Near Intents replaces a rejected token once without re-signing for missing orders or service downtime', async () => {
  const harness = fixture()
  const client = harness.client()
  await client.query(scope, order)
  harness.reject('token-1')
  assert.deepEqual(await client.query(scope, order), { status: 'SUCCESS' })
  assert.equal(harness.signatures(), 2)
  harness.fail(404)
  assert.equal(await client.query(scope, order), null)
  for (const failure of [503, 'timeout']) {
    harness.fail(failure)
    assert.equal(await client.query(scope, order), null)
    const requests = harness.requests()
    assert.equal(await client.query(scope, order), null)
    assert.equal(harness.requests(), requests)
    harness.advance(31_000)
    harness.fail(null)
    assert.deepEqual(await client.query(scope, order), { status: 'SUCCESS' })
  }
  assert.equal(harness.signatures(), 2)
  harness.fail(401)
  const requests = harness.requests()
  assert.equal(await client.query(scope, order), null)
  assert.equal(harness.requests() - requests, 2)
  assert.equal(harness.signatures(), 3)
  harness.fail(null)
  assert.equal(await harness.client(true).query(scope, order), null)
})

test('Near Intents polls with explicit device authorization without invoking the device again', async () => {
  const harness = fixture()
  const client = harness.client(true)
  const signedChallenges = []
  assert.equal(await client.query(scope, order), null)
  assert.equal(
    await client.authorizeOwner(scope, async input => {
      signedChallenges.push(input.message)
      return { signature: 'test-signature' }
    }),
    true
  )
  assert.deepEqual(await harness.client(true).query(scope, order), { status: 'SUCCESS' })
  harness.reject('token-0')
  assert.equal(await client.query(scope, order), null)
  assert.deepEqual(signedChallenges, [message])
})

test('Near Intents signs only the documented challenge and decodes a NEAR nonce without rewriting the message', () => {
  const withMessage = value => ({ data: { ...challenge, signingInput: { message: value } } })
  assert.throws(() =>
    parseNearIntentsChallenge(withMessage(`${message}\nTransfer funds`), 'evm', now)
  )
  assert.throws(() => parseNearIntentsChallenge({ data: challenge }, 'evm', now + 60_000))
  const nonce = new Uint8Array(32).fill(7)
  const near = parseNearIntentsChallenge(
    {
      data: {
        ...challenge,
        signingMethod: 'NEP-413',
        signingInput: {
          message: statement,
          recipient: 'rhea.near',
          nonce: Buffer.from(nonce).toString('base64')
        }
      }
    },
    'near',
    now
  )
  assert.equal(near.message, statement)
  assert.equal(near.near.recipient, 'rhea.near')
  assert.deepEqual(near.near.nonce, nonce)
})

test('nearOneClickSigningAccount resolves NEAR main and incognito Near Intents viewers', () => {
  const mainNear = '90b10ce55cb9e2661d50ffcaf6345473401155f9fb5bda4394dd00f712084f9b'
  const peaNear = '332366d9139684925fc844cf81a4af07bdf770c4d0f83b5b3ae7e407cdd65ff5'
  assert.equal(
    nearIntentsSigningAccount({
      mainAccountId: mainNear,
      peaAddress: peaNear,
      walletAddress: peaNear
    }),
    'incognito'
  )
  assert.equal(
    nearIntentsSigningAccount({
      mainAccountId: mainNear,
      peaAddress: peaNear,
      walletAddress: mainNear
    }),
    'main'
  )
  assert.equal(
    nearIntentsSigningAccount({
      mainAccountId: mainNear,
      peaAddress: peaNear,
      walletAddress: 'aa'.repeat(32)
    }),
    null
  )
  assert.equal(
    nearIntentsSigningAccount({
      mainAccountId: mainNear,
      peaAddress: mainNear,
      walletAddress: 'bb'.repeat(32)
    }),
    null
  )
})

test('Near Intents unsupported_wallet_type ends the order instead of leaving it pending', async () => {
  const tokens = {
    read: async () => 'token',
    write: async () => {},
    invalidate: async () => {}
  }
  const rejected = new NearIntentsStatusClient({
    tokens,
    now: () => now,
    request: async url => {
      if (String(url.pathname).endsWith('/status/owner')) {
        throw new FetchHttpError(400, 'Bad Request', '{"code":"unsupported_wallet_type"}')
      }
      throw new Error(`unexpected ${url.pathname}`)
    },
    resolveSigner: async () => async () => ({ signature: 'sig' })
  })
  assert.deepEqual(await rejected.query(scope, order), {
    status: 'FAILED',
    code: 'unsupported_wallet_type'
  })

  const unsigned = new NearIntentsStatusClient({
    tokens: { read: async () => null, write: async () => {}, invalidate: async () => {} },
    now: () => now,
    request: async () => {
      throw new Error('should not request')
    },
    resolveSigner: async () => {
      throw new NearIntentsUnsupportedWalletError()
    }
  })
  assert.deepEqual(await unsigned.query(scope, order), {
    status: 'FAILED',
    code: 'unsupported_wallet_type'
  })

  const other = new NearIntentsStatusClient({
    tokens,
    now: () => now,
    request: async () => {
      throw new FetchHttpError(400, 'Bad Request', 'quote expired')
    },
    resolveSigner: async () => async () => ({ signature: 'sig' })
  })
  await assert.rejects(() => other.query(scope, order), FetchHttpError)
})
