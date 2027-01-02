import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import {
  cancelAllLedgerSigning,
  cancelLedgerSigning,
  cancelLedgerSigningForHost,
  configureLedgerSigningCoordinator,
  getLedgerSigningRequest,
  openLedgerSigningTab,
  registerLedgerSigningTabLifecycle,
  requestLedgerSignature,
  submitLedgerSigningResponse
} from '../../../src/background/hardware/ledger-signing-coordinator.ts'
import { ed25519 } from '@noble/curves/ed25519'
import { utils } from 'near-api-js'
import { createEvmPersonalMessageSummary } from '../../../src/core/keyring/domain/evm-personal-message-summary.ts'
import { sha256 } from '../../../src/infrastructure/keyring/multichain/signing-adapter-common.ts'
import { ledgerBitcoinMessageSummary } from '../../../src/background/hardware/ledger-bitcoin-dapp-review.ts'
import { getBitcoinChainId, getZcashChainId } from '../../../src/core/chains/registry/index.ts'
import { parseLedgerPendingSigning } from '../../../src/core/keyring/protocol/ledger-signing.ts'
import {
  buildNearDelegateActionPayload,
  buildNearMessagePayload
} from '../../../src/infrastructure/keyring/multichain/near-signing-payload.ts'
import {
  registerSigningHost,
  currentSigningHost,
  runWithSigningHost,
  senderIsRegisteredSigningHost,
  unregisterSigningHost
} from '../../../src/background/hardware/signing-host.ts'

const records = new Map()
const removedListeners = []
const tabs = []
const removedTabIds = []
const tabMessages = []
const notifications = []
let nextTabId = 10
let scopeAllowed = true
let payloadAllowed = true
let failRemoval = false
let removalGate = null
let removalStarted = null

globalThis.chrome = {
  storage: {
    session: {
      async set(items) {
        for (const [key, value] of Object.entries(items)) records.set(key, value)
      },
      async remove(key) {
        if (removalGate) {
          removalStarted?.()
          await removalGate
        }
        if (failRemoval) throw new Error('Session storage unavailable')
        records.delete(key)
      }
    }
  },
  tabs: {
    async create(input) {
      const tab = { id: nextTabId++, ...input }
      tabs.push(tab)
      return tab
    },
    async remove(id) {
      removedTabIds.push(id)
      for (const listener of removedListeners) listener(id)
    },
    async sendMessage(tabId, message) {
      tabMessages.push({ tabId, message })
    },
    onRemoved: {
      addListener(listener) {
        removedListeners.push(listener)
      }
    }
  },
  runtime: {
    id: 'wallet',
    getURL(path) {
      return `chrome-extension://wallet/${path}`
    },
    async sendMessage(message) {
      notifications.push(message)
    }
  }
}

const walletHostSender = {
  id: 'wallet',
  url: 'chrome-extension://wallet/index.html?surface=side-panel',
  documentId: 'wallet-doc',
  frameId: 0
}
const mismatchedHostSender = {
  id: 'wallet',
  url: 'chrome-extension://wallet/index.html?surface=side-panel',
  documentId: 'other-doc',
  frameId: 0
}
const liveSidePanelHostSender = {
  id: 'wallet',
  url: 'chrome-extension://wallet/index.html?surface=side-panel',
  origin: 'chrome-extension://wallet'
}

configureLedgerSigningCoordinator(async () => {
  if (!scopeAllowed) throw new Error('Active account changed')
})
registerLedgerSigningTabLifecycle()

const scope = { keyDomainId: 'key-domain:ledger', accountId: 'account:ledger', chainId: 'eip155:1' }
const request = {
  kind: 'personal-sign',
  derivationPath: "m/44'/60'/0'/0/0",
  expectedAddress: '0x0000000000000000000000000000000000000001',
  messageHex: '0x6869'
}

async function personalSummary() {
  const bytes = new TextEncoder().encode('hi')
  return createEvmPersonalMessageSummary(
    scope.chainId,
    request.expectedAddress,
    bytes,
    await sha256(bytes)
  )
}

async function begin(overrides = {}) {
  const binding = {
    scope,
    summary: await personalSummary(),
    expiresAt: Date.now() + 5_000,
    payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
    validate: async () => {
      if (!payloadAllowed) throw new Error('Signing payload changed')
    },
    ...overrides
  }
  const previousIds = new Set([...records.values()].map(item => item.requestId))
  const promise = requestLedgerSignature({ ...request }, binding)
  void promise.catch(() => {})
  let record
  for (let attempt = 0; attempt < 100; attempt += 1) {
    record = [...records.values()].find(
      item => !previousIds.has(item.requestId) && item.tabId !== undefined
    )
    if (record) break
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.ok(record)
  return { promise, record, binding }
}

afterEach(async () => {
  failRemoval = false
  removalGate = null
  removalStarted = null
  await cancelAllLedgerSigning('Test cleanup')
  records.clear()
  tabs.length = 0
  removedTabIds.length = 0
  tabMessages.length = 0
  notifications.length = 0
  scopeAllowed = true
  payloadAllowed = true
  unregisterSigningHost(walletHostSender)
  unregisterSigningHost(mismatchedHostSender)
  unregisterSigningHost(liveSidePanelHostSender)
})

it('invalidates durable native signing tabs even when no device request is waiting', async () => {
  await cancelAllLedgerSigning('Network mode changed')
  assert.deepEqual(notifications, [{ type: 'LEDGER_SIGNING_CANCELLED' }])
})

it('binds concurrent requests to their own tabs and consumes each response once', async () => {
  const first = await begin()
  const second = await begin()
  assert.notEqual(first.record.requestId, second.record.requestId)
  assert.notEqual(first.record.tabId, second.record.tabId)
  await assert.rejects(
    getLedgerSigningRequest(first.record.requestId, second.record.tabId),
    /tab does not match/
  )
  assert.equal(
    (await getLedgerSigningRequest(first.record.requestId, first.record.tabId)).request.messageHex,
    '0x6869'
  )
  await submitLedgerSigningResponse(
    first.record.requestId,
    { signatureHex: 'first' },
    first.record.tabId
  )
  assert.deepEqual(await first.promise, { signatureHex: 'first' })
  await assert.rejects(
    submitLedgerSigningResponse(
      first.record.requestId,
      { signatureHex: 'again' },
      first.record.tabId
    ),
    /interrupted/
  )
  await submitLedgerSigningResponse(
    second.record.requestId,
    { signatureHex: 'second' },
    second.record.tabId
  )
  assert.deepEqual(await second.promise, { signatureHex: 'second' })
  assert.equal(records.size, 0)
})

it('rechecks scope, payload binding and request bytes before submission', async () => {
  const active = await begin()
  scopeAllowed = false
  await assert.rejects(
    submitLedgerSigningResponse(active.record.requestId, {}, active.record.tabId),
    /Active account changed/
  )
  scopeAllowed = true
  payloadAllowed = false
  await assert.rejects(
    submitLedgerSigningResponse(active.record.requestId, {}, active.record.tabId),
    /Signing payload changed/
  )
  payloadAllowed = true
  active.record.request.messageHex = '0x00'
  await assert.rejects(
    submitLedgerSigningResponse(active.record.requestId, {}, active.record.tabId),
    /payload changed/
  )
  await cancelAllLedgerSigning('Changed request')
  await assert.rejects(active.promise, /Changed request/)
})

it('rejects a pending signing view with a mismatched request chain or summary', async () => {
  const origin = JSON.stringify(['https://host.example', 'https://dapp.example'])
  const active = await begin({ origin })
  const parsed = parseLedgerPendingSigning(active.record)
  assert.equal(parsed.origin, origin)
  assert.equal(parsed.request.kind, 'personal-sign')
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...active.record,
        scope: { ...active.record.scope, chainId: 'near:mainnet' }
      }),
    /chain/
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...active.record,
        requestDigest: 'not-a-digest'
      }),
    /digest/
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...active.record,
        summary: { ...active.record.summary, schema: 'near.transaction.v1' }
      }),
    /summary/
  )
  assert.throws(
    () => parseLedgerPendingSigning({ ...active.record, origin: 'https://dapp.example/path' }),
    /origin/
  )
  assert.throws(
    () => parseLedgerPendingSigning({ ...active.record, expiresAt: Date.now() - 1 }),
    /expired/
  )
})

it('accepts a confidential purpose on NEAR NEP-413 messages only', async () => {
  const privateKey = new Uint8Array(32).fill(7)
  const publicKey = ed25519.getPublicKey(privateKey)
  const nearKey = `ed25519:${utils.serialize.base_encode(publicKey)}`
  const address = Buffer.from(publicKey).toString('hex')
  const chainId = 'near:mainnet'
  const built = await buildNearMessagePayload(
    {
      kind: 'near-nep413-message',
      chainId,
      accountIndex: 0,
      request: {
        chainId,
        accountIndex: 0,
        accountId: address,
        message: 'Authorize NEAR Confidential',
        recipient: 'intents.near',
        nonce: Buffer.alloc(32, 4).toString('base64'),
        callbackUrl: null,
        state: null
      }
    },
    nearKey,
    address
  )
  const pending = {
    requestId: crypto.randomUUID(),
    request: {
      kind: 'near-nep413-message',
      chainId,
      path: "m/44'/397'/0'/0'/1'",
      payloadBase64: built.payloadBase64,
      expectedPublicKey: nearKey
    },
    scope: { ...scope, chainId },
    payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
    expiresAt: Date.now() + 5_000,
    summary: built.summary,
    requestDigest: 'b'.repeat(64)
  }
  for (const purpose of ['confidential-session', 'confidential-order-status']) {
    assert.equal(parseLedgerPendingSigning({ ...pending, purpose }).purpose, purpose)
  }
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...pending,
        purpose: 'confidential-session',
        origin: 'https://example.test'
      }),
    /purpose/
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...pending,
        request: { ...pending.request, kind: 'near-transaction' },
        purpose: 'confidential-session'
      }),
    /purpose/
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...pending,
        request: { ...pending.request, kind: 'near-transaction' },
        purpose: 'confidential-order-status'
      }),
    /purpose/
  )
  assert.equal(parseLedgerPendingSigning(pending).purpose, undefined)
  const personal = await begin({ purpose: 'confidential-session' })
  assert.equal(parseLedgerPendingSigning(personal.record).purpose, 'confidential-session')
  await cancelAllLedgerSigning('Test cleanup')
})

it('accepts a NEAR delegate-action request with the matching summary schema', async () => {
  const privateKey = new Uint8Array(32).fill(7)
  const publicKey = ed25519.getPublicKey(privateKey)
  const nearKey = `ed25519:${utils.serialize.base_encode(publicKey)}`
  const address = Buffer.from(publicKey).toString('hex')
  const chainId = 'near:mainnet'
  const built = await buildNearDelegateActionPayload(
    {
      kind: 'near-delegate-action',
      chainId,
      accountIndex: 0,
      delegateAction: {
        chainId,
        accountIndex: 0,
        signerId: address,
        receiverId: 'recipient.near',
        nonce: '1',
        maxBlockHeight: '2000',
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    },
    nearKey,
    address
  )
  const pending = {
    requestId: crypto.randomUUID(),
    request: {
      kind: 'near-delegate-action',
      chainId,
      path: "m/44'/397'/0'/0'/1'",
      payloadBase64: built.payloadBase64,
      expectedPublicKey: nearKey
    },
    scope: { ...scope, chainId },
    payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
    expiresAt: Date.now() + 5_000,
    summary: built.summary,
    requestDigest: 'b'.repeat(64)
  }
  assert.equal(parseLedgerPendingSigning(pending).request.kind, 'near-delegate-action')
  assert.equal(parseLedgerPendingSigning(pending).summary.schema, 'near.delegate-action.v1')
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...pending,
        summary: { ...pending.summary, schema: 'near.transaction.v1' }
      }),
    /summary/
  )
})

it('accepts optional display token metadata and rejects an invalid entry', async () => {
  const active = await begin()
  assert.equal(parseLedgerPendingSigning(active.record).displayTokenMetadata, undefined)
  const entry = {
    contractAddress: '0xa9251ca90E909CB71783723713B21E4233fbf1B1',
    symbol: 'AUSDT',
    decimals: 18
  }
  assert.deepEqual(
    parseLedgerPendingSigning({ ...active.record, displayTokenMetadata: [entry] })
      .displayTokenMetadata,
    [entry]
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...active.record,
        displayTokenMetadata: [{ ...entry, decimals: 256 }]
      }),
    /display token metadata|decimals/i
  )
  const stored = await begin({ displayTokenMetadata: [entry] })
  assert.deepEqual(stored.record.displayTokenMetadata, [entry])
  assert.equal(stored.record.requestDigest, active.record.requestDigest)
})

it('accepts optional Cluster transfer labels and rejects illegal sequence, total, origin, or request type', async () => {
  const clusterTransfer = {
    sequence: 1,
    total: 3,
    amountRaw: '1230000000000000000000000',
    decimals: 24,
    symbol: 'NEAR'
  }
  const active = await begin()
  assert.equal(parseLedgerPendingSigning(active.record).clusterTransfer, undefined)
  assert.deepEqual(
    parseLedgerPendingSigning({ ...active.record, clusterTransfer }).clusterTransfer,
    clusterTransfer
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...active.record,
        clusterTransfer: { ...clusterTransfer, sequence: 0 }
      }),
    /Cluster transfer|sequence/
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...active.record,
        clusterTransfer: { ...clusterTransfer, sequence: 4 }
      }),
    /Cluster transfer|sequence/
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...active.record,
        clusterTransfer: { ...clusterTransfer, total: 1 }
      }),
    /Cluster transfer|total/
  )
  const originated = await begin({
    origin: JSON.stringify(['https://host.example', 'https://dapp.example'])
  })
  assert.throws(
    () => parseLedgerPendingSigning({ ...originated.record, clusterTransfer }),
    /Cluster transfer/
  )
  const stored = await begin({ clusterTransfer })
  assert.deepEqual(stored.record.clusterTransfer, clusterTransfer)
  assert.equal(stored.record.requestDigest, active.record.requestDigest)
  const privateKey = new Uint8Array(32).fill(7)
  const publicKey = ed25519.getPublicKey(privateKey)
  const nearKey = `ed25519:${utils.serialize.base_encode(publicKey)}`
  const address = Buffer.from(publicKey).toString('hex')
  const chainId = 'near:mainnet'
  const built = await buildNearMessagePayload(
    {
      kind: 'near-nep413-message',
      chainId,
      accountIndex: 0,
      request: {
        chainId,
        accountIndex: 0,
        accountId: address,
        message: 'Cluster withdraw intent',
        recipient: 'intents.near',
        nonce: Buffer.alloc(32, 4).toString('base64'),
        callbackUrl: null,
        state: null
      }
    },
    nearKey,
    address
  )
  const pending = {
    requestId: crypto.randomUUID(),
    request: {
      kind: 'near-nep413-message',
      chainId,
      path: "m/44'/397'/0'/0'/1'",
      payloadBase64: built.payloadBase64,
      expectedPublicKey: nearKey
    },
    scope: { ...scope, chainId },
    payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
    expiresAt: Date.now() + 5_000,
    summary: built.summary,
    requestDigest: 'b'.repeat(64)
  }
  assert.deepEqual(
    parseLedgerPendingSigning({ ...pending, clusterTransfer }).clusterTransfer,
    clusterTransfer
  )
  assert.throws(
    () =>
      parseLedgerPendingSigning({
        ...pending,
        request: { ...pending.request, kind: 'near-transaction' },
        clusterTransfer
      }),
    /Cluster transfer/
  )
  await cancelAllLedgerSigning('Test cleanup')
})

it('rejects a Bitcoin request bound to a Zcash chain before opening a signing session', async () => {
  const address = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'
  const message = 'Review'
  const summary = await ledgerBitcoinMessageSummary(getBitcoinChainId('mainnet'), address, message)
  await assert.rejects(
    requestLedgerSignature(
      {
        kind: 'bip322-simple',
        accountPath: "m/84'/0'/0'",
        masterFingerprintHex: '00000000',
        expectedAddress: address,
        network: 'mainnet',
        message
      },
      {
        scope: { ...scope, chainId: getZcashChainId('mainnet') },
        summary,
        expiresAt: Date.now() + 5_000,
        payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
        validate: async () => {}
      }
    ),
    /Bitcoin network does not match request chain/
  )
  assert.equal(records.size, 0)
})

it('preserves empty and whitespace-bearing BIP-322 messages in pending signing views', async () => {
  const chainId = getBitcoinChainId('mainnet')
  const address = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'
  for (const message of ['', '  sign this message \n']) {
    const summary = await ledgerBitcoinMessageSummary(chainId, address, message)
    const pending = {
      requestId: crypto.randomUUID(),
      request: {
        kind: 'bip322-simple',
        accountPath: "m/84'/0'/0'",
        masterFingerprintHex: '00000000',
        expectedAddress: address,
        network: 'mainnet',
        message
      },
      scope: { ...scope, chainId },
      payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
      expiresAt: Date.now() + 5_000,
      summary,
      requestDigest: 'b'.repeat(64)
    }
    const parsed = parseLedgerPendingSigning(pending)
    assert.equal(parsed.request.message, message)
    assert.equal(parsed.summary.fields.message.value, message)
  }
})

it('rejects a signature when cancellation arrives during session cleanup', async () => {
  const controller = new AbortController()
  const active = await begin({ signal: controller.signal })
  let releaseRemoval
  const removalEntered = new Promise(resolve => {
    removalStarted = resolve
  })
  removalGate = new Promise(resolve => {
    releaseRemoval = resolve
  })
  try {
    const submission = submitLedgerSigningResponse(
      active.record.requestId,
      { signatureHex: 'signed' },
      active.record.tabId
    )
    await removalEntered
    controller.abort(new Error('Cancelled during cleanup'))
    releaseRemoval()
    await assert.rejects(submission, /Cancelled during cleanup/)
    await assert.rejects(active.promise, /cancelled/i)
  } finally {
    releaseRemoval?.()
    removalGate = null
    removalStarted = null
  }
})

it('rejects a signature when its tab closes during session cleanup', async () => {
  const active = await begin()
  let releaseRemoval
  const removalEntered = new Promise(resolve => {
    removalStarted = resolve
  })
  removalGate = new Promise(resolve => {
    releaseRemoval = resolve
  })
  try {
    const submission = submitLedgerSigningResponse(
      active.record.requestId,
      { signatureHex: 'signed' },
      active.record.tabId
    )
    await removalEntered
    await chrome.tabs.remove(active.record.tabId)
    releaseRemoval()
    await assert.rejects(submission, /interrupted|tab was closed/)
    await assert.rejects(active.promise, /tab was closed/)
  } finally {
    releaseRemoval?.()
    removalGate = null
    removalStarted = null
  }
})

it('blocks duplicate reads and submissions while a signature is being consumed', async () => {
  const active = await begin()
  let releaseRemoval
  const removalEntered = new Promise(resolve => {
    removalStarted = resolve
  })
  removalGate = new Promise(resolve => {
    releaseRemoval = resolve
  })
  try {
    const submission = submitLedgerSigningResponse(
      active.record.requestId,
      { signatureHex: 'first' },
      active.record.tabId
    )
    await removalEntered
    await assert.rejects(
      getLedgerSigningRequest(active.record.requestId, active.record.tabId),
      /already being submitted/
    )
    await assert.rejects(
      submitLedgerSigningResponse(
        active.record.requestId,
        { signatureHex: 'second' },
        active.record.tabId
      ),
      /already being submitted/
    )
    releaseRemoval()
    await submission
    assert.deepEqual(await active.promise, { signatureHex: 'first' })
    assert.equal(records.size, 0)
  } finally {
    releaseRemoval?.()
    removalGate = null
    removalStarted = null
  }
})

it('cancels on abort, tab close and expiry without leaving session records', async () => {
  const controller = new AbortController()
  const aborted = await begin({ signal: controller.signal })
  controller.abort()
  await assert.rejects(aborted.promise, /cancelled/)
  const closed = await begin()
  for (const listener of removedListeners) listener(closed.record.tabId)
  await assert.rejects(closed.promise, /tab was closed/)
  const expiring = await begin({ expiresAt: Date.now() + 30 })
  await assert.rejects(expiring.promise, /expired/)
  assert.equal(records.size, 0)
})

it('does not open a tab when the signal aborts while the request digest is pending', async () => {
  const bytes = new TextEncoder().encode('hi')
  const summary = createEvmPersonalMessageSummary(
    scope.chainId,
    request.expectedAddress,
    bytes,
    await sha256(bytes)
  )
  const controller = new AbortController()
  const originalDigest = crypto.subtle.digest
  let releaseDigest
  let digestStarted
  const started = new Promise(resolve => {
    digestStarted = resolve
  })
  const gate = new Promise(resolve => {
    releaseDigest = resolve
  })
  crypto.subtle.digest = async function (...args) {
    digestStarted()
    await gate
    return originalDigest.apply(this, args)
  }
  try {
    const pending = requestLedgerSignature(request, {
      scope,
      summary,
      expiresAt: Date.now() + 5_000,
      payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
      validate: async () => {},
      signal: controller.signal
    })
    await started
    controller.abort(new Error('Late abort'))
    releaseDigest()
    await assert.rejects(pending, /Late abort/)
    assert.equal(tabs.length, 0)
    assert.equal(records.size, 0)
  } finally {
    crypto.subtle.digest = originalDigest
    releaseDigest?.()
  }
})

it('settles cancelled and submitted requests when session record deletion fails', async () => {
  const cancelled = await begin()
  failRemoval = true
  for (const listener of removedListeners) listener(cancelled.record.tabId)
  await assert.rejects(cancelled.promise, /tab was closed/)

  failRemoval = false
  const submitted = await begin()
  failRemoval = true
  await assert.rejects(
    submitLedgerSigningResponse(
      submitted.record.requestId,
      { signatureHex: 'signature' },
      submitted.record.tabId
    ),
    /state could not be cleared/
  )
  await assert.rejects(submitted.promise, /state could not be cleared/)
})

it('fails closed after service-worker module reload and clears its stale session record', async () => {
  const active = await begin()
  const restarted = await import(
    `../../../src/background/hardware/ledger-signing-coordinator.ts?restart=${Date.now()}`
  )
  await assert.rejects(
    restarted.getLedgerSigningRequest(active.record.requestId, active.record.tabId),
    /interrupted/
  )
  assert.equal(records.size, 0)
  await cancelAllLedgerSigning('Service worker restarted')
  await assert.rejects(active.promise, /Service worker restarted/)
})

it('binds an approval host tab and does not open or remove it', async () => {
  const started = tabs.length
  const session = await begin({ hostTabId: 42 })
  for (let attempt = 0; attempt < 50 && tabMessages.length === 0; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.equal(tabs.length, started)
  assert.equal(session.record.tabId, 42)
  assert.deepEqual(tabMessages, [
    {
      tabId: 42,
      message: { type: 'LEDGER_INLINE_SIGNING', requestId: session.record.requestId }
    }
  ])
  assert.equal(removedTabIds.includes(42), false)
  for (const listener of removedListeners) listener(42)
  await assert.rejects(session.promise, /tab was closed/)
  assert.equal(removedTabIds.includes(42), false)
})

it('still opens the Ledger sign tab when the approval host is omitted', async () => {
  const session = await begin()
  assert.match(tabs.at(-1).url, /#\/hardware\/ledger-sign\?requestId=/)
  assert.equal(session.record.tabId, tabs.at(-1).id)
  assert.equal(
    tabMessages.some(entry => entry.message?.type === 'LEDGER_INLINE_SIGNING'),
    false
  )
})

it('moves an approval request onto the Ledger sign tab and cancels only that tab', async () => {
  const session = await begin({ hostTabId: 42 })
  for (let attempt = 0; attempt < 50 && tabMessages.length === 0; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  const inlineBefore = tabMessages.filter(
    entry => entry.message?.type === 'LEDGER_INLINE_SIGNING'
  ).length
  assert.equal(inlineBefore, 1)
  const opened = tabs.length
  await openLedgerSigningTab(session.record.requestId, 42)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(tabs.length, opened + 1)
  const signTab = tabs.at(-1)
  assert.equal(
    signTab.url,
    `chrome-extension://wallet/index.html#/hardware/ledger-sign?requestId=${encodeURIComponent(session.record.requestId)}`
  )
  assert.equal(
    tabMessages.filter(entry => entry.message?.type === 'LEDGER_INLINE_SIGNING').length,
    inlineBefore
  )
  assert.equal(
    notifications.some(entry => entry?.type === 'LEDGER_SIGNING_CANCELLED'),
    false
  )
  assert.equal(records.get(`ledger_signing_${session.record.requestId}`).tabId, signTab.id)
  assert.equal(
    (await getLedgerSigningRequest(session.record.requestId, signTab.id)).requestId,
    session.record.requestId
  )
  await assert.rejects(getLedgerSigningRequest(session.record.requestId, 42), /tab does not match/)
  let settled = false
  session.promise.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    }
  )
  for (const listener of removedListeners) listener(42)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(settled, false)
  for (const listener of removedListeners) listener(signTab.id)
  await assert.rejects(session.promise, /tab was closed/)
})

it('notifies the wallet host when the Ledger sign tab submits after handoff', async () => {
  const session = await begin({ hostTabId: 42 })
  for (let attempt = 0; attempt < 50 && tabMessages.length === 0; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  await openLedgerSigningTab(session.record.requestId, 42)
  const signTab = tabs.at(-1)
  notifications.length = 0
  await submitLedgerSigningResponse(
    session.record.requestId,
    { signatureHex: 'handed-off' },
    signTab.id
  )
  assert.deepEqual(await session.promise, { signatureHex: 'handed-off' })
  assert.deepEqual(
    notifications.filter(entry => entry?.type === 'LEDGER_SIGNING_COMPLETED'),
    [{ type: 'LEDGER_SIGNING_COMPLETED', requestId: session.record.requestId }]
  )
  assert.equal(
    notifications.some(entry => entry?.type === 'LEDGER_SIGNING_CANCELLED'),
    false
  )
})

it('rejects a retarget from another tab without opening a sign tab', async () => {
  const session = await begin({ hostTabId: 42 })
  const opened = tabs.length
  await assert.rejects(openLedgerSigningTab(session.record.requestId, 7), /tab does not match/)
  await assert.rejects(
    openLedgerSigningTab(session.record.requestId, undefined),
    /tab does not match/
  )
  assert.equal(tabs.length, opened)
  assert.equal(records.get(`ledger_signing_${session.record.requestId}`).tabId, 42)
})

it('does not open a sign tab while the approval response is being submitted', async () => {
  const session = await begin({ hostTabId: 42 })
  let releaseRemoval
  const removalEntered = new Promise(resolve => {
    removalStarted = resolve
  })
  removalGate = new Promise(resolve => {
    releaseRemoval = resolve
  })
  try {
    const submission = submitLedgerSigningResponse(
      session.record.requestId,
      { signatureHex: 'signed' },
      42
    )
    await removalEntered
    const opened = tabs.length
    await assert.rejects(
      openLedgerSigningTab(session.record.requestId, 42),
      /already being submitted/
    )
    assert.equal(tabs.length, opened)
    releaseRemoval()
    await submission
    assert.deepEqual(await session.promise, { signatureHex: 'signed' })
  } finally {
    releaseRemoval?.()
    removalGate = null
    removalStarted = null
  }
})

it('removes the new sign tab when the request disappears during retarget', async () => {
  const session = await begin({ hostTabId: 42 })
  const original = chrome.tabs.create
  chrome.tabs.create = async input => {
    await cancelLedgerSigning(session.record.requestId, 'Request disappeared')
    return original(input)
  }
  try {
    await assert.rejects(openLedgerSigningTab(session.record.requestId, 42), /interrupted/)
    await assert.rejects(session.promise, /disappeared/)
    assert.equal(removedTabIds.includes(tabs.at(-1).id), true)
  } finally {
    chrome.tabs.create = original
  }
})

it('registers a side panel host when Chrome omits documentId', async () => {
  const binding = registerSigningHost(liveSidePanelHostSender)
  assert.equal(typeof binding.hostDocumentId, 'string')
  assert.equal(senderIsRegisteredSigningHost(liveSidePanelHostSender), true)
  const started = tabs.length
  const summary = await personalSummary()
  const promise = requestLedgerSignature(
    { ...request },
    {
      scope,
      summary,
      expiresAt: Date.now() + 5_000,
      payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
      validate: async () => {},
      hostDocumentId: binding.hostDocumentId
    }
  )
  void promise.catch(() => {})
  let record
  for (let attempt = 0; attempt < 100; attempt += 1) {
    record = [...records.values()].find(item => item.hostDocumentId === binding.hostDocumentId)
    if (record) break
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.ok(record)
  assert.equal(tabs.length, started)
  await assert.rejects(
    submitLedgerSigningResponse(
      record.requestId,
      { signatureHex: 'nope' },
      undefined,
      mismatchedHostSender
    ),
    /tab does not match/
  )
  await submitLedgerSigningResponse(
    record.requestId,
    { signatureHex: 'hosted' },
    undefined,
    liveSidePanelHostSender
  )
  assert.deepEqual(await promise, { signatureHex: 'hosted' })
  unregisterSigningHost(liveSidePanelHostSender)
  assert.equal(senderIsRegisteredSigningHost(liveSidePanelHostSender), false)
  assert.throws(
    () =>
      registerSigningHost({
        id: 'wallet',
        url: 'chrome-extension://wallet/index.html',
        origin: 'chrome-extension://wallet'
      }),
    /cannot host device signing/
  )
})

it('does not redirect a pending approval to an overlapping or closed host', async () => {
  const original = registerSigningHost(walletHostSender)
  registerSigningHost(mismatchedHostSender)
  await runWithSigningHost(walletHostSender, async () => {
    await runWithSigningHost(mismatchedHostSender, async () => {
      assert.throws(currentSigningHost, /Ambiguous/)
    })
    assert.deepEqual(currentSigningHost(), original)
    unregisterSigningHost(walletHostSender)
    assert.throws(currentSigningHost, /no longer registered/)
  })
  assert.deepEqual(currentSigningHost(), {})
})

it('keeps signing on a registered wallet host when the request omits host fields', async () => {
  registerSigningHost(walletHostSender)
  const started = tabs.length
  const summary = await personalSummary()
  const promise = runWithSigningHost(walletHostSender, () =>
    requestLedgerSignature(
      { ...request },
      {
        scope,
        summary,
        expiresAt: Date.now() + 5_000,
        payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
        validate: async () => {}
      }
    )
  )
  void promise.catch(() => {})
  let record
  for (let attempt = 0; attempt < 100; attempt += 1) {
    record = [...records.values()].find(item => item.hostDocumentId === 'wallet-doc')
    if (record) break
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.ok(record)
  assert.equal(tabs.length, started)
  assert.deepEqual(
    notifications.filter(entry => entry?.type === 'LEDGER_INLINE_SIGNING'),
    [
      {
        type: 'LEDGER_INLINE_SIGNING',
        requestId: record.requestId,
        hostDocumentId: 'wallet-doc'
      }
    ]
  )
  await submitLedgerSigningResponse(
    record.requestId,
    { signatureHex: 'hosted' },
    undefined,
    walletHostSender
  )
  assert.deepEqual(await promise, { signatureHex: 'hosted' })
  unregisterSigningHost(walletHostSender)
})

it('binds a wallet host document and does not open a signing tab', async () => {
  registerSigningHost(walletHostSender)
  const started = tabs.length
  const summary = await personalSummary()
  const promise = requestLedgerSignature(
    { ...request },
    {
      scope,
      summary,
      expiresAt: Date.now() + 5_000,
      payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
      validate: async () => {},
      hostDocumentId: 'wallet-doc'
    }
  )
  void promise.catch(() => {})
  let record
  for (let attempt = 0; attempt < 100; attempt += 1) {
    record = [...records.values()].find(item => item.hostDocumentId === 'wallet-doc')
    if (record) break
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.ok(record)
  assert.equal(tabs.length, started)
  assert.deepEqual(
    notifications.filter(entry => entry?.type === 'LEDGER_INLINE_SIGNING'),
    [
      {
        type: 'LEDGER_INLINE_SIGNING',
        requestId: record.requestId,
        hostDocumentId: 'wallet-doc'
      }
    ]
  )
  await assert.rejects(
    submitLedgerSigningResponse(
      record.requestId,
      { signatureHex: 'nope' },
      undefined,
      mismatchedHostSender
    ),
    /tab does not match/
  )
  await submitLedgerSigningResponse(
    record.requestId,
    { signatureHex: 'hosted' },
    undefined,
    walletHostSender
  )
  assert.deepEqual(await promise, { signatureHex: 'hosted' })
})

it('cancels waiting Ledger signing only for the dismissed approval host', async () => {
  const kept = await begin({ hostTabId: 42 })
  const other = await begin({ hostTabId: 43 })
  registerSigningHost(walletHostSender)
  const summary = await personalSummary()
  const panelPromise = requestLedgerSignature(
    { ...request },
    {
      scope,
      summary,
      expiresAt: Date.now() + 5_000,
      payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
      validate: async () => {},
      hostDocumentId: 'wallet-doc'
    }
  )
  void panelPromise.catch(() => {})
  let panelRecord
  for (let attempt = 0; attempt < 100; attempt += 1) {
    panelRecord = [...records.values()].find(item => item.hostDocumentId === 'wallet-doc')
    if (panelRecord) break
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.ok(panelRecord)
  await cancelLedgerSigningForHost({ hostTabId: 42 })
  await assert.rejects(kept.promise, /approval was closed/)
  await cancelLedgerSigningForHost({ hostDocumentId: 'wallet-doc' })
  await assert.rejects(panelPromise, /approval was closed/)
  await submitLedgerSigningResponse(
    other.record.requestId,
    { signatureHex: 'kept' },
    other.record.tabId
  )
  assert.deepEqual(await other.promise, { signatureHex: 'kept' })
})

it('rejects a mismatched tab sender for a bound host tab', async () => {
  const session = await begin({ hostTabId: 42 })
  await assert.rejects(
    submitLedgerSigningResponse(session.record.requestId, { signatureHex: 'nope' }, 7, {
      id: 'wallet',
      tab: { id: 7 }
    }),
    /tab does not match/
  )
  await submitLedgerSigningResponse(session.record.requestId, { signatureHex: 'hosted' }, 42)
  assert.deepEqual(await session.promise, { signatureHex: 'hosted' })
})
