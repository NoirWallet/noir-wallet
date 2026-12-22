import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { publicKeyToAddress } from 'viem/accounts'
import {
  cancelIncognitoDeviceRequests,
  confirmLedgerIncognito,
  getLedgerIncognitoRequest,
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
    create: async () => {
      createdTabs += 1
      return { id: nextId++ }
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
})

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
