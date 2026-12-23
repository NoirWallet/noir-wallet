import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  OneClickStatusClient,
  oneClickTokenKey
} from '../../../src/background/one-click-status-client.ts'
import { parseOneClickChallenge } from '../../../src/services/swap/one-click-status-api.ts'
import { FetchHttpError, FetchTimeoutError } from '../../../src/lib/fetch/index.ts'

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
const order = { depositAddress: 'depositAddress', depositMemo: '  memo +&=  ' }
const challenge = {
  challengeId: 'challenge-id',
  signingMethod: 'personal_sign',
  expiresAt: new Date(now + 60_000).toISOString(),
  signingInput: { message }
}

test('ready Zcash 1Click authorization leaves sync running and rejects a changed transparent signer', async t => {
  const previousLocation = globalThis.location
  const previousChrome = globalThis.chrome
  const previousLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  t.after(() => {
    globalThis.location = previousLocation
    globalThis.chrome = previousChrome
    if (previousLocks) Object.defineProperty(navigator, 'locks', previousLocks)
    else delete navigator.locks
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_name, operation) => operation() }
  })
  const walletAddress = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  const addresses = { transparent: walletAddress, transparentAddressIndex: 0 }
  const account = { id: scope.accountId, derivationIndex: 0, addresses }
  const wallets = [{ id: scope.walletId, accounts: [account] }]
  const state = { currentNetwork: scope.network, wallets }
  globalThis.location = new URL('chrome-extension://test/background.html')
  globalThis.chrome = {
    storage: {
      local: { get: async () => ({ wallet_state: { state } }) },
      session: {},
      onChanged: { addListener() {} }
    },
    runtime: {}
  }
  const { resolveOneClickSigner, resolveZcashOneClickViewer } =
    await import('../../../src/background/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/credential-session.ts')
  const { backgroundZcashWalletRuntime } =
    await import('../../../src/background/zcash-wallet-runtime.ts')
  const { syncScheduler } = await import('../../../src/background/sync-scheduler.ts')
  const core = {
    signMessage: t.mock.fn(async input => {
      assert.equal(input, message)
      return { address: walletAddress, signature: 'synthetic-zcash-signature' }
    })
  }
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({ kind: 'credential' }))
  t.mock.method(credentialSession, 'getZcashPublicKey', async () => ({ address: walletAddress }))
  t.mock.method(backgroundZcashWalletRuntime, 'getReadyAccountCore', (walletId, accountId) => {
    assert.equal(walletId, scope.walletId)
    assert.equal(accountId, scope.accountId)
    return core
  })
  t.mock.method(syncScheduler, 'pauseForTx', () => assert.fail('ready 1Click must not pause sync'))

  const viewer = await resolveZcashOneClickViewer(scope, walletAddress, 'shielded')
  assert.deepEqual(viewer, { chainFamily: 'zcash', walletAddress, signingMode: 'derived' })
  const sign = await resolveOneClickSigner({ ...scope, viewer })
  const proofInput = { message, expiresAt: Date.now() + 60_000 }
  assert.deepEqual(await sign(proofInput), { signature: 'synthetic-zcash-signature' })

  const signTransparent = await resolveOneClickSigner({
    ...scope,
    viewer: { ...viewer, signingMode: 'transparent' }
  })
  addresses.transparent = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
  await assert.rejects(signTransparent(proofInput), /1Click order wallet is unavailable/)
  assert.equal(core.signMessage.mock.callCount(), 1)
})

test('unready Zcash 1Click authorization restores the credential session before signing', async t => {
  const previousLocation = globalThis.location
  const previousChrome = globalThis.chrome
  const previousLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  t.after(() => {
    globalThis.location = previousLocation
    globalThis.chrome = previousChrome
    if (previousLocks) Object.defineProperty(navigator, 'locks', previousLocks)
    else delete navigator.locks
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_name, operation) => operation() }
  })
  const walletAddress = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  const account = {
    id: scope.accountId,
    derivationIndex: 0,
    addresses: { transparent: walletAddress, transparentAddressIndex: 0 }
  }
  const wallets = [{ id: scope.walletId, keySource: 'software', accounts: [account] }]
  globalThis.location = new URL('chrome-extension://test/background.html')
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({ wallet_state: { state: { currentNetwork: scope.network, wallets } } })
      },
      session: {},
      onChanged: { addListener() {} }
    },
    runtime: {}
  }
  const { resolveOneClickSigner } = await import('../../../src/background/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/credential-session.ts')
  const { backgroundZcashWalletRuntime } =
    await import('../../../src/background/zcash-wallet-runtime.ts')
  const { syncScheduler } = await import('../../../src/background/sync-scheduler.ts')
  const core = {
    isReady: () => true,
    signMessage: t.mock.fn(async () => ({
      address: walletAddress,
      signature: 'synthetic-zcash-signature'
    }))
  }
  let ready = false
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({ kind: 'credential' }))
  t.mock.method(credentialSession, 'getZcashPublicKey', async () => ({ address: walletAddress }))
  t.mock.method(credentialSession, 'bindZcashCredential', async walletId => {
    assert.equal(walletId, scope.walletId)
    return true
  })
  t.mock.method(backgroundZcashWalletRuntime, 'getReadyAccountCore', () => (ready ? core : null))
  t.mock.method(backgroundZcashWalletRuntime, 'restoreFromCredentialSession', async () => {
    ready = true
    return true
  })
  t.mock.method(backgroundZcashWalletRuntime, 'getWalletCore', async () => {
    throw new Error('Wallet not unlocked')
  })
  t.mock.method(syncScheduler, 'waitForWalletSyncIdle', async () => true)

  const sign = await resolveOneClickSigner({
    ...scope,
    viewer: { chainFamily: 'zcash', walletAddress, signingMode: 'transparent' }
  })
  assert.deepEqual(await sign({ message, expiresAt: Date.now() + 60_000 }), {
    signature: 'synthetic-zcash-signature'
  })
  assert.equal(core.signMessage.mock.callCount(), 1)
})

test('unavailable Zcash 1Click signer does not surface Wallet not unlocked', async t => {
  const previousLocation = globalThis.location
  const previousChrome = globalThis.chrome
  const previousLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  t.after(() => {
    globalThis.location = previousLocation
    globalThis.chrome = previousChrome
    if (previousLocks) Object.defineProperty(navigator, 'locks', previousLocks)
    else delete navigator.locks
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_name, operation) => operation() }
  })
  const walletAddress = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  const account = {
    id: scope.accountId,
    derivationIndex: 0,
    addresses: { transparent: walletAddress, transparentAddressIndex: 0 }
  }
  globalThis.location = new URL('chrome-extension://test/background.html')
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({
          wallet_state: {
            state: {
              currentNetwork: scope.network,
              wallets: [{ id: scope.walletId, keySource: 'software', accounts: [account] }]
            }
          }
        })
      },
      session: {},
      onChanged: { addListener() {} }
    },
    runtime: {}
  }
  const { resolveOneClickSigner } = await import('../../../src/background/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/credential-session.ts')
  const { backgroundZcashWalletRuntime } =
    await import('../../../src/background/zcash-wallet-runtime.ts')
  const { syncScheduler } = await import('../../../src/background/sync-scheduler.ts')
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({ kind: 'credential' }))
  t.mock.method(credentialSession, 'bindZcashCredential', async () => false)
  t.mock.method(backgroundZcashWalletRuntime, 'getReadyAccountCore', () => null)
  t.mock.method(backgroundZcashWalletRuntime, 'restoreFromCredentialSession', async () => false)
  t.mock.method(backgroundZcashWalletRuntime, 'getWalletCore', async () => ({
    isReady: () => false,
    signMessage: async () => {
      throw new Error('Wallet not unlocked')
    }
  }))
  t.mock.method(syncScheduler, 'waitForWalletSyncIdle', async () => true)

  const sign = await resolveOneClickSigner({
    ...scope,
    viewer: { chainFamily: 'zcash', walletAddress, signingMode: 'transparent' }
  })
  assert.equal(await sign({ message, expiresAt: Date.now() + 60_000 }), null)
})

function fixture() {
  const saved = new Map()
  const tokens = {
    read: async account => saved.get(oneClickTokenKey(account)) ?? null,
    write: async (account, token) => saved.set(oneClickTokenKey(account), token),
    invalidate: async (account, rejected) => {
      const key = oneClickTokenKey(account)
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
      assert.deepEqual(init.json, {
        chainFamily: scope.viewer.chainFamily,
        walletAddress: scope.viewer.walletAddress
      })
      return { data: challenge }
    }
    if (url.pathname.endsWith('/verify')) {
      assert.deepEqual(init.json, {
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
    new OneClickStatusClient({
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

test('1Click order status reuses one proof across concurrent orders and starts locked with a stored token', async () => {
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
    { ...scope, viewer: { ...scope.viewer, walletAddress: `0x${'b'.repeat(40)}` } }
  ])
    assert.equal(await locked.query(other, order), null)
  assert.equal(harness.signatures(), 1)
})

test('1Click replaces a rejected token once without re-signing for missing orders or service downtime', async () => {
  const harness = fixture()
  const client = harness.client()
  await client.query(scope, order)
  harness.reject('token-1')
  assert.deepEqual(await client.query(scope, order), { status: 'SUCCESS' })
  assert.equal(harness.signatures(), 2)
  harness.fail(404)
  assert.equal(await client.query(scope, order, { requireAuthorization: true }), null)
  for (const failure of [503, 'timeout']) {
    harness.fail(failure)
    assert.equal(await client.query(scope, order, { requireAuthorization: true }), null)
    const requests = harness.requests()
    assert.equal(await client.query(scope, order), null)
    assert.equal(harness.requests(), requests)
    harness.advance(31_000)
    harness.fail(null)
    assert.deepEqual(await client.query(scope, order), { status: 'SUCCESS' })
  }
  assert.equal(harness.signatures(), 2)
})

test('1Click polls with explicit device authorization without invoking the device again', async () => {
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
  await assert.rejects(client.query(scope, order, { requireAuthorization: true }), /authorization/)
  assert.equal(await client.query(scope, order), null)
  assert.deepEqual(signedChallenges, [message])
})

test('1Click signs only the documented challenge and decodes a NEAR nonce without rewriting the message', () => {
  const withMessage = value => ({ data: { ...challenge, signingInput: { message: value } } })
  assert.throws(() => parseOneClickChallenge(withMessage(`${message}\nTransfer funds`), 'evm', now))
  assert.throws(() => parseOneClickChallenge({ data: challenge }, 'evm', now + 60_000))
  const nonce = new Uint8Array(32).fill(7)
  const near = parseOneClickChallenge(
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
