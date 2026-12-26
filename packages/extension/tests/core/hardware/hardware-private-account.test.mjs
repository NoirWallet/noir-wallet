import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { publicKeyToAddress } from 'viem/accounts'
import {
  cancelIncognitoDeviceRequests,
  cancelLedgerIncognitoRequestsForHost,
  confirmLedgerIncognito,
  confirmLedgerNearPrivate,
  getLedgerIncognitoRequest,
  openLedgerIncognitoTab,
  registerIncognitoDeviceTabLifecycle,
  requestKeystoneIncognitoExport,
  submitLedgerIncognitoResponse
} from '../../../src/background/hardware/incognito-device.ts'
import {
  registerSigningHost,
  runWithSigningHost,
  unregisterSigningHost
} from '../../../src/background/hardware/signing-host.ts'
import { INCOGNITO_DEVICE_PORT } from '../../../src/lib/hardware-incognito-device.ts'

function event() {
  const listeners = new Set()
  return {
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    fire: (...args) => listeners.forEach(listener => listener(...args))
  }
}

const onConnect = event()
const onRemoved = event()
const onUpdated = event()
let nextId = 1
let opened
let createdTabs = 0
const createdTabRecords = []
const tabMessages = []
const runtimeMessages = []
globalThis.chrome = {
  runtime: {
    id: 'wallet',
    getURL: path => `chrome-extension://wallet/${path}`,
    onConnect,
    sendMessage: async message => {
      runtimeMessages.push(message)
    }
  },
  tabs: {
    onRemoved,
    onUpdated,
    create: async input => {
      createdTabs += 1
      const tab = { id: nextId++, url: input?.url }
      createdTabRecords.push(tab)
      return tab
    },
    update: async (id, { url }) => opened.resolve({ id, url }),
    remove: async id => onRemoved.fire(id),
    sendMessage: async (tabId, message) => {
      tabMessages.push({ tabId, message })
    }
  }
}
registerIncognitoDeviceTabLifecycle()

const hostSender = {
  id: 'wallet',
  frameId: 0,
  url: 'chrome-extension://wallet/index.html?surface=hardware-wallet',
  tab: {
    id: 7,
    url: 'chrome-extension://wallet/index.html?surface=hardware-wallet'
  }
}
const otherTabSender = {
  id: 'wallet',
  frameId: 0,
  url: 'chrome-extension://wallet/index.html?surface=hardware-wallet',
  tab: {
    id: 8,
    url: 'chrome-extension://wallet/index.html?surface=hardware-wallet'
  }
}
const documentHostSender = {
  id: 'wallet',
  frameId: 0,
  url: 'chrome-extension://wallet/index.html?surface=side-panel',
  documentId: 'wallet-doc'
}
const otherDocumentSender = {
  id: 'wallet',
  frameId: 0,
  url: 'chrome-extension://wallet/index.html?surface=side-panel',
  documentId: 'other-doc'
}
const incognitoTabSender = {
  id: 'wallet',
  frameId: 0,
  url: 'chrome-extension://wallet/index.html',
  tab: {
    id: 9,
    url: 'chrome-extension://wallet/index.html#/hardware/incognito?requestId=old'
  }
}

afterEach(() => {
  cancelIncognitoDeviceRequests('Test cleanup')
  unregisterSigningHost(hostSender)
  unregisterSigningHost(otherTabSender)
  unregisterSigningHost(documentHostSender)
  unregisterSigningHost(otherDocumentSender)
  tabMessages.length = 0
  runtimeMessages.length = 0
  createdTabRecords.length = 0
})

function ledgerIncognitoTabSender(tab, requestId) {
  const url = `chrome-extension://wallet/index.html#/hardware/ledger-incognito?requestId=${requestId}`
  return {
    id: 'wallet',
    frameId: 0,
    url: 'chrome-extension://wallet/index.html',
    tab: { id: tab.id, url: tab.url ?? url }
  }
}

function connect(tab, overrides = {}) {
  const requestId = new URLSearchParams(tab.url.split('?')[1]).get('requestId')
  const ready = Promise.withResolvers()
  const port = {
    name: INCOGNITO_DEVICE_PORT + requestId,
    sender: { id: 'wallet', frameId: 0, url: tab.url.split('#')[0], tab, ...overrides },
    onDisconnect: event(),
    onMessage: event(),
    disconnected: false,
    disconnect: () => {
      port.disconnected = true
    },
    postMessage: ready.resolve,
    view: ready.promise
  }
  onConnect.fire(port)
  return port
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const value = predicate()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  throw new Error('Timed out waiting for Ledger Incognito delivery')
}

async function beginLedgerConfirm(sender = hostSender) {
  registerSigningHost(sender)
  const beforeTabs = createdTabs
  const beforeTabMessages = tabMessages.length
  const beforeRuntimeMessages = runtimeMessages.length
  const result = runWithSigningHost(sender, () =>
    confirmLedgerIncognito("m/44'/60'/0'/0/4", primary.address, async () => {})
  )
  void result.catch(() => {})
  const delivered = await waitFor(() =>
    sender.tab?.id !== undefined
      ? tabMessages
          .slice(beforeTabMessages)
          .find(entry => entry.message?.type === 'LEDGER_INLINE_INCOGNITO')
      : runtimeMessages
          .slice(beforeRuntimeMessages)
          .find(message => message?.type === 'LEDGER_INLINE_INCOGNITO')
  )
  const requestId = delivered.message?.requestId ?? delivered.requestId
  return { result, requestId, beforeTabs }
}

const nearPublic = {
  nonce: Buffer.alloc(32, 7).toString('base64'),
  chainId: 'near:mainnet',
  publicAddress: '11'.repeat(32),
  publicKey: 'ed25519:11111111111111111111111111111111',
  publicPath: "m/44'/397'/0'/0'/0'",
  accountIndex: 0
}
const nearProof = {
  address: '22'.repeat(32),
  publicKey: 'ed25519:22222222222222222222222222222222',
  signatures: ['a'.repeat(88), 'b'.repeat(88)]
}

async function beginNearConfirm(
  sender = hostSender,
  commit = async () => true,
  validate = async () => {}
) {
  registerSigningHost(sender)
  const beforeTabs = createdTabs
  const beforeTabMessages = tabMessages.length
  const beforeRuntimeMessages = runtimeMessages.length
  const result = runWithSigningHost(sender, () =>
    confirmLedgerNearPrivate(nearPublic, validate, commit)
  )
  void result.catch(() => {})
  const delivered = await waitFor(() =>
    sender.tab?.id !== undefined
      ? tabMessages
          .slice(beforeTabMessages)
          .find(entry => entry.message?.type === 'LEDGER_INLINE_INCOGNITO')
      : runtimeMessages
          .slice(beforeRuntimeMessages)
          .find(message => message?.type === 'LEDGER_INLINE_INCOGNITO')
  )
  const requestId = delivered.message?.requestId ?? delivered.requestId
  return { result, requestId, beforeTabs }
}

const primary = {
  publicKey:
    '0x0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8'
}
primary.address = publicKeyToAddress(primary.publicKey).toLowerCase()
const incognito = {
  publicKey:
    '0x04c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee51ae168fea63dc339a3c58419466ceaeef7f632653266d0e1236431a950cfe52a'
}
incognito.address = publicKeyToAddress(incognito.publicKey).toLowerCase()
const accountExport = {
  protocol: 'crypto-multi-accounts-v1',
  masterFingerprintHex: '01234567',
  keys: [
    {
      derivationPath: "m/44'/60'/0'",
      publicKeyHex: '02' + primary.publicKey.slice(4, 68),
      chainCodeHex: '11'.repeat(32)
    }
  ]
}

it('confirms a Ledger pair on the registered wallet host without opening a setup tab', async () => {
  const { result, requestId, beforeTabs } = await beginLedgerConfirm()
  assert.equal(createdTabs, beforeTabs)
  const view = await getLedgerIncognitoRequest(requestId, hostSender)
  assert.equal(view.publicAddress, primary.address)
  assert.equal(view.incognitoPath, "m/44'/60'/1000000'/0/4")
  await submitLedgerIncognitoResponse(requestId, { kind: 'ledger', primary, incognito }, hostSender)
  assert.deepEqual(await result, { ...incognito, derivationPath: view.incognitoPath })
})

it('rejects Ledger confirmation when no wallet host is bound', async () => {
  const beforeTabs = createdTabs
  await assert.rejects(
    confirmLedgerIncognito("m/44'/60'/0'/0/4", primary.address, async () => {}),
    /wallet/
  )
  assert.equal(createdTabs, beforeTabs)
})

it('confirms a Ledger NEAR Incognito proof on the registered wallet host without opening a setup tab', async () => {
  const commits = []
  const { result, requestId, beforeTabs } = await beginNearConfirm(
    hostSender,
    async (verified, live) => {
      commits.push({ verified, live: live() })
      return true
    }
  )
  assert.equal(createdTabs, beforeTabs)
  const view = await getLedgerIncognitoRequest(requestId, hostSender)
  assert.equal(view.chain, 'near')
  assert.equal(view.publicAddress, nearPublic.publicAddress)
  assert.equal(view.publicKey, nearPublic.publicKey)
  assert.equal(view.incognitoPath, "m/44'/397'/1000000'/0'/0'")
  await submitLedgerIncognitoResponse(
    requestId,
    { kind: 'ledger', verified: nearProof },
    hostSender
  )
  assert.equal(await result, true)
  assert.deepEqual(commits, [{ verified: nearProof, live: true }])
})

it('completes Ledger NEAR Incognito after the binding commit changes the account generation', async () => {
  let saved = false
  const { result, requestId } = await beginNearConfirm(
    hostSender,
    async () => {
      saved = true
      return true
    },
    async () => {
      if (saved) throw new Error('Incognito setup was interrupted. Review this action again.')
    }
  )
  await submitLedgerIncognitoResponse(
    requestId,
    { kind: 'ledger', verified: nearProof },
    hostSender
  )
  assert.equal(saved, true)
  assert.equal(await result, true)
})

it('rejects Ledger NEAR confirmation when no wallet host is bound', async () => {
  const beforeTabs = createdTabs
  await assert.rejects(
    confirmLedgerNearPrivate(
      nearPublic,
      async () => {},
      async () => true
    ),
    /wallet/
  )
  assert.equal(createdTabs, beforeTabs)
})

it('rejects Ledger NEAR Incognito submit from a non-host or when the proof is rejected', async () => {
  const tabSession = await beginNearConfirm()
  registerSigningHost(otherTabSender)
  await assert.rejects(
    submitLedgerIncognitoResponse(
      tabSession.requestId,
      { kind: 'ledger', verified: nearProof },
      otherTabSender
    ),
    /does not match|Unauthorized|host/
  )
  cancelIncognitoDeviceRequests('Test cleanup')
  await assert.rejects(tabSession.result, /interrupted|cleanup/)

  const rejected = await beginNearConfirm(hostSender, async verified => {
    if (!verified || typeof verified !== 'object' || !Array.isArray(verified.signatures)) {
      throw new Error('Invalid NEAR verification result')
    }
    return true
  })
  await assert.rejects(
    submitLedgerIncognitoResponse(
      rejected.requestId,
      { kind: 'ledger', verified: { address: nearProof.address, publicKey: nearProof.publicKey } },
      hostSender
    ),
    /verify/
  )
  await assert.rejects(rejected.result, /verify/)
})

it('rejects Ledger Incognito submit from a non-host or unbound tab or document', async () => {
  const tabSession = await beginLedgerConfirm()
  registerSigningHost(otherTabSender)
  await assert.rejects(
    submitLedgerIncognitoResponse(
      tabSession.requestId,
      { kind: 'ledger', primary, incognito },
      otherTabSender
    ),
    /does not match|Unauthorized|host/
  )
  await assert.rejects(
    submitLedgerIncognitoResponse(
      tabSession.requestId,
      { kind: 'ledger', primary, incognito },
      incognitoTabSender
    ),
    /does not match|host/
  )
  cancelIncognitoDeviceRequests('Test cleanup')
  await assert.rejects(tabSession.result, /interrupted|cleanup/)

  const documentSession = await beginLedgerConfirm(documentHostSender)
  registerSigningHost(otherDocumentSender)
  await assert.rejects(
    getLedgerIncognitoRequest(documentSession.requestId, otherDocumentSender),
    /does not match|host/
  )
  await assert.rejects(
    submitLedgerIncognitoResponse(
      documentSession.requestId,
      { kind: 'ledger', primary, incognito },
      otherDocumentSender
    ),
    /does not match|host/
  )
  cancelIncognitoDeviceRequests('Test cleanup')
  await assert.rejects(documentSession.result, /interrupted|cleanup/)
})

it('rejects mismatched Ledger Public accounts and invalid target keys', async () => {
  for (const response of [
    { primary: incognito, incognito: primary },
    { primary, incognito: { ...incognito, publicKey: primary.publicKey } },
    { primary, incognito: primary }
  ]) {
    const { result, requestId } = await beginLedgerConfirm()
    await assert.rejects(
      submitLedgerIncognitoResponse(requestId, { kind: 'ledger', ...response }, hostSender),
      /verify|match/
    )
    await assert.rejects(result, /verify/)
  }
})

it('accepts only a parsed Keystone Multi-Coin export and rechecks account state on submission', async () => {
  for (const scenario of ['valid', 'invalid', 'changed']) {
    opened = Promise.withResolvers()
    let active = true
    const result = requestKeystoneIncognitoExport(async () => {
      assert.ok(active)
    })
    const port = connect(await opened.promise)
    assert.equal((await port.view).kind, 'keystone')
    active = scenario !== 'changed'
    port.onMessage.fire({
      kind: 'keystone',
      accountExport: scenario === 'invalid' ? {} : accountExport
    })
    if (scenario === 'valid') assert.deepEqual(await result, accountExport)
    else await assert.rejects(result, /verify/)
  }
})

it('rejects an expired response even when the expiry timer has not fired', async context => {
  opened = Promise.withResolvers()
  const result = requestKeystoneIncognitoExport(async () => {})
  const port = connect(await opened.promise)
  const { expiresAt } = await port.view
  context.mock.method(Date, 'now', () => expiresAt)
  port.onMessage.fire({ kind: 'keystone', accountExport })
  await assert.rejects(result, /expired/)
})

it('rejects an expired Ledger Incognito response even when the expiry timer has not fired', async context => {
  const { result, requestId } = await beginLedgerConfirm()
  const view = await getLedgerIncognitoRequest(requestId, hostSender)
  context.mock.method(Date, 'now', () => view.expiresAt)
  await assert.rejects(
    submitLedgerIncognitoResponse(requestId, { kind: 'ledger', primary, incognito }, hostSender),
    /expired/
  )
  await assert.rejects(result, /expired/)
})

it('discards a response if the tab closes, navigates or the wallet locks during validation', async () => {
  for (const scenario of ['removed', 'disconnected', 'navigated', 'locked']) {
    opened = Promise.withResolvers()
    const gate = Promise.withResolvers()
    let validating = false
    const result = requestKeystoneIncognitoExport(async () => {
      if (validating) await gate.promise
    })
    const tab = await opened.promise
    const port = connect(tab)
    await port.view
    validating = true
    port.onMessage.fire({ kind: 'keystone', accountExport })
    if (scenario === 'removed') onRemoved.fire(tab.id)
    if (scenario === 'disconnected') port.onDisconnect.fire()
    if (scenario === 'navigated') onUpdated.fire(tab.id, { url: tab.url + '0' })
    if (scenario === 'locked') cancelIncognitoDeviceRequests('Wallet locked')
    gate.resolve()
    await assert.rejects(result, /interrupted|locked/)
    assert.ok(port.disconnected)
  }
})

it('cancels a pending Ledger Incognito confirmation when the wallet locks', async () => {
  const { result } = await beginLedgerConfirm()
  cancelIncognitoDeviceRequests('Wallet locked')
  await assert.rejects(result, /locked/)
})

it('cancels a pending Ledger NEAR Incognito confirmation when the wallet locks', async () => {
  const { result } = await beginNearConfirm()
  cancelIncognitoDeviceRequests('Wallet locked')
  await assert.rejects(result, /locked/)
})

it('rejects an expired Ledger NEAR Incognito response even when the expiry timer has not fired', async context => {
  const { result, requestId } = await beginNearConfirm()
  const view = await getLedgerIncognitoRequest(requestId, hostSender)
  context.mock.method(Date, 'now', () => view.expiresAt)
  await assert.rejects(
    submitLedgerIncognitoResponse(requestId, { kind: 'ledger', verified: nearProof }, hostSender),
    /expired/
  )
  await assert.rejects(result, /expired/)
})

it('moves a Ledger Incognito request onto an independent tab the host can no longer submit', async () => {
  const { result, requestId, beforeTabs } = await beginLedgerConfirm()
  await openLedgerIncognitoTab(requestId, hostSender)
  assert.equal(createdTabs, beforeTabs + 1)
  const tab = createdTabRecords.at(-1)
  assert.equal(
    tab.url,
    `chrome-extension://wallet/index.html#/hardware/ledger-incognito?requestId=${encodeURIComponent(requestId)}`
  )
  await assert.rejects(getLedgerIncognitoRequest(requestId, hostSender), /does not match|host|tab/)
  const tabSender = ledgerIncognitoTabSender(tab, requestId)
  const view = await getLedgerIncognitoRequest(requestId, tabSender)
  assert.equal(view.publicAddress, primary.address)
  await submitLedgerIncognitoResponse(requestId, { kind: 'ledger', primary, incognito }, tabSender)
  assert.deepEqual(await result, { ...incognito, derivationPath: view.incognitoPath })
  assert.equal(
    runtimeMessages.some(
      message => message?.type === 'LEDGER_INCOGNITO_COMPLETED' && message.requestId === requestId
    ),
    true
  )
})

it('moves a Ledger NEAR Incognito request onto an independent tab', async () => {
  const { result, requestId, beforeTabs } = await beginNearConfirm()
  await openLedgerIncognitoTab(requestId, hostSender)
  assert.equal(createdTabs, beforeTabs + 1)
  const tab = createdTabRecords.at(-1)
  const tabSender = ledgerIncognitoTabSender(tab, requestId)
  await assert.rejects(
    submitLedgerIncognitoResponse(requestId, { kind: 'ledger', verified: nearProof }, hostSender),
    /does not match|host|tab/
  )
  await submitLedgerIncognitoResponse(
    requestId,
    { kind: 'ledger', verified: nearProof },
    tabSender
  )
  assert.equal(await result, true)
})

it('cancels a handed-off Ledger Incognito request when the independent tab closes', async () => {
  const { result, requestId } = await beginLedgerConfirm()
  await openLedgerIncognitoTab(requestId, hostSender)
  const tab = createdTabRecords.at(-1)
  onRemoved.fire(tab.id)
  await assert.rejects(result, /closed|interrupted/)
})

it('keeps a handed-off Ledger Incognito request alive after the original host unregisters', async () => {
  const { result, requestId } = await beginLedgerConfirm()
  await openLedgerIncognitoTab(requestId, hostSender)
  const tab = createdTabRecords.at(-1)
  cancelLedgerIncognitoRequestsForHost({ hostTabId: 7 }, 'Incognito setup was interrupted.')
  unregisterSigningHost(hostSender)
  const tabSender = ledgerIncognitoTabSender(tab, requestId)
  const view = await getLedgerIncognitoRequest(requestId, tabSender)
  await submitLedgerIncognitoResponse(requestId, { kind: 'ledger', primary, incognito }, tabSender)
  assert.deepEqual(await result, { ...incognito, derivationPath: view.incognitoPath })
})

it('still opens the Keystone Incognito setup tab', async () => {
  opened = Promise.withResolvers()
  const beforeTabs = createdTabs
  const result = requestKeystoneIncognitoExport(async () => {})
  const tab = await opened.promise
  assert.equal(createdTabs, beforeTabs + 1)
  assert.match(tab.url, /\/hardware\/incognito\?requestId=/)
  const port = connect(tab)
  assert.equal((await port.view).kind, 'keystone')
  cancelIncognitoDeviceRequests('Test cleanup')
  await assert.rejects(result, /interrupted|cleanup/)
})
