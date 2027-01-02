import assert from 'node:assert/strict'
import { test } from 'node:test'

// Evaluated by the config module at import time, as the isolated extension build defines it.
globalThis.__TRANSPORT_PROVIDERS__ = [
  { id: 'first', name: 'First', page: 'first.html' },
  { id: 'second', name: 'Second', page: 'second.html' }
]

const {
  parseTransportRouting,
  readTransportRouting,
  readTransportRoutingFromBackground,
  readTransportPrewarmOriginsFromBackground,
  transportSendTimeout,
  writeTransportPrivateBroadcastEnabled,
  writeTransportRouteGroup
} = await import('../../../../src/infrastructure/transport/preferences.ts')
const { PRIVATE_TRANSPORT } = await import('../../../../src/config/private-transport.ts')
const { broadcastTransaction } =
  await import('../../../../src/infrastructure/chains/transaction-broadcast.ts')
const { createChromeStorageAdapter } = await import('../../../../src/lib/chrome-storage-adapter.ts')
const { isTrustedRuntimeMessageSender, parseTrustedExtensionRuntimeMessage } =
  await import('../../../../src/lib/runtime-message-security.ts')
const { createTransportRoutingSettings } =
  await import('../../../../src/background/settings/transport-routing-settings.ts')

const SETTINGS_KEY = 'wallet_settings'

function stubExtensionStorage(t, initial = {}) {
  const stored = new Map(Object.entries(initial))
  const originalChrome = globalThis.chrome
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return { [key]: stored.get(key) }
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) stored.set(key, value)
        }
      }
    }
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: async (_name, operation) => operation() } }
  })
  t.after(() => {
    globalThis.chrome = originalChrome
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
  })
  return stored
}

const settings = state => JSON.stringify({ state, version: 0 })

const EVERY_GROUP = ['estimate', 'broadcast', 'history']
const ALL_GROUPS = Object.fromEntries(EVERY_GROUP.map(group => [group, true]))
const NO_GROUPS = Object.fromEntries(EVERY_GROUP.map(group => [group, false]))

test('private routing never fans out signed bytes or retries an uncertain delivery', async context => {
  stubExtensionStorage(context, {
    [SETTINGS_KEY]: settings({
      privateTransportEnabled: true,
      privateTransportGroups: ['broadcast']
    })
  })
  const attempts = []
  const endpoints = ['https://primary.example', 'https://secondary.example']
  await assert.rejects(
    broadcastTransaction(
      endpoints,
      async endpoint => {
        attempts.push(endpoint)
        throw new Error('uncertain delivery')
      },
      { url: endpoint => endpoint }
    ),
    /uncertain delivery/
  )
  assert.deepEqual(attempts, [endpoints[0]])
})

test('unreadable settings leave the routing preference unknown instead of off', async t => {
  assert.throws(() => parseTransportRouting('{not json'))
  assert.throws(() => parseTransportRouting(null))
  for (const enabled of [undefined, null, 1, 'false']) {
    assert.throws(() =>
      parseTransportRouting(
        settings({ privateTransportEnabled: enabled, privateTransportGroups: ['broadcast'] })
      )
    )
  }
  stubExtensionStorage(t, { [SETTINGS_KEY]: '{not json' })
  await assert.rejects(readTransportRouting())
})

test('routing follows the saved groups and does not invent missing choices', () => {
  assert.deepEqual(parseTransportRouting(undefined), {
    providerId: 'first',
    enabled: false,
    groups: NO_GROUPS
  })
  assert.throws(() => parseTransportRouting(settings({ privateTransportEnabled: true })))
  assert.deepEqual(
    parseTransportRouting(settings({ privateTransportEnabled: true, privateTransportGroups: [] })),
    { providerId: 'first', enabled: true, groups: NO_GROUPS }
  )
  assert.deepEqual(
    parseTransportRouting(
      settings({ privateTransportEnabled: true, privateTransportGroups: EVERY_GROUP })
    ),
    { providerId: 'first', enabled: true, groups: ALL_GROUPS }
  )
})

test('switching providers preserves protected groups and pins the selected provider', async t => {
  stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({
      privateTransportEnabled: true,
      privateTransportGroups: ['broadcast']
    })
  })
  const settingsService = createTransportRoutingSettings({
    applySendTimeout: async () => {},
    reloadWalletConnections: async () => {},
    openTunnel: async () => {},
    closeTunnel: async () => {}
  })
  await settingsService.setProvider('second')
  await assert.rejects(settingsService.setProvider('missing'))
  assert.deepEqual(await readTransportRouting(), {
    providerId: 'second',
    enabled: true,
    groups: { ...NO_GROUPS, broadcast: true }
  })
})

test('invalid groups block routing unless private transport is explicitly off', async t => {
  for (const invalid of ['broadcast', ['broadcast', 1], ['unknown'], null]) {
    const state = { privateTransportGroups: invalid }
    assert.throws(() =>
      parseTransportRouting(settings({ ...state, privateTransportEnabled: true }))
    )
    assert.deepEqual(
      parseTransportRouting(settings({ ...state, privateTransportEnabled: false })),
      {
        providerId: 'first',
        enabled: false,
        groups: NO_GROUPS
      }
    )
  }
  stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({ privateTransportEnabled: true, privateTransportGroups: 'broadcast' })
  })
  await assert.rejects(readTransportRouting())
  await writeTransportPrivateBroadcastEnabled(false)
  assert.equal((await readTransportRouting()).enabled, false)
})

test('a group choice is saved next to the other wallet settings', async t => {
  const stored = stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({
      networkMode: 'testnet',
      privateTransportEnabled: true,
      privateTransportGroups: []
    })
  })
  const historyRouted = {
    providerId: 'first',
    enabled: true,
    groups: { ...NO_GROUPS, history: true }
  }
  assert.deepEqual(await writeTransportRouteGroup('history', true), historyRouted)
  await writeTransportRouteGroup('estimate', true)
  // Turning a group on twice does not list it twice; the list keeps the settings order.
  await writeTransportRouteGroup('history', true)
  assert.deepEqual(JSON.parse(stored.get(SETTINGS_KEY)).state, {
    networkMode: 'testnet',
    privateTransportEnabled: true,
    privateTransportGroups: ['estimate', 'history']
  })

  assert.deepEqual(await writeTransportRouteGroup('estimate', false), historyRouted)
  // Turning the main switch off leaves the saved groups as they are.
  await writeTransportPrivateBroadcastEnabled(false)
  assert.deepEqual(await readTransportRouting(), { ...historyRouted, enabled: false })
  // Turning it on routes every group again, whatever was left on before.
  await writeTransportPrivateBroadcastEnabled(true)
  assert.deepEqual(await readTransportRouting(), {
    providerId: 'first',
    enabled: true,
    groups: ALL_GROUPS
  })
})

test('the routing preference is saved next to the other wallet settings', async t => {
  const stored = stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({ networkMode: 'testnet', zeroIndexerEnabled: false })
  })
  assert.equal((await readTransportRouting()).enabled, false)

  await writeTransportPrivateBroadcastEnabled(true)
  assert.equal((await readTransportRouting()).enabled, true)
  // Turning private routing on saves every request group with it, in the same write.
  assert.deepEqual(JSON.parse(stored.get(SETTINGS_KEY)).state, {
    networkMode: 'testnet',
    zeroIndexerEnabled: false,
    privateTransportProvider: 'first',
    privateTransportEnabled: true,
    privateTransportGroups: EVERY_GROUP
  })

  await writeTransportPrivateBroadcastEnabled(false)
  assert.equal((await readTransportRouting()).enabled, false)
})

test('a popup settings write can neither drop nor set the routing preference', async t => {
  const stored = stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({
      networkMode: 'testnet',
      privateTransportEnabled: true,
      privateTransportProvider: 'second'
    })
  })
  const adapter = createChromeStorageAdapter('local')

  // The popup store does not carry the preference, so its snapshot omits it.
  await adapter.setItem(
    SETTINGS_KEY,
    settings({ networkMode: 'testnet', balancesHidden: true, privateTransportProvider: 'first' })
  )
  assert.equal(JSON.parse(stored.get(SETTINGS_KEY)).state.privateTransportProvider, 'second')
  assert.equal(JSON.parse(stored.get(SETTINGS_KEY)).state.privateTransportEnabled, true)
  assert.equal(JSON.parse(stored.get(SETTINGS_KEY)).state.balancesHidden, true)

  await writeTransportPrivateBroadcastEnabled(false)
  await adapter.setItem(
    SETTINGS_KEY,
    settings({ networkMode: 'testnet', privateTransportEnabled: true })
  )
  assert.equal((await readTransportRouting()).enabled, false)

  // The same holds for the group choices.
  await writeTransportRouteGroup('broadcast', true)
  await adapter.setItem(
    SETTINGS_KEY,
    settings({ networkMode: 'testnet', privateTransportGroups: [] })
  )
  assert.deepEqual(JSON.parse(stored.get(SETTINGS_KEY)).state.privateTransportGroups, ['broadcast'])

  // Before the background ever committed a choice, a page cannot introduce one either.
  stored.set(SETTINGS_KEY, settings({ networkMode: 'testnet' }))
  await adapter.setItem(
    SETTINGS_KEY,
    settings({
      networkMode: 'testnet',
      privateTransportEnabled: true,
      privateTransportGroups: ['broadcast']
    })
  )
  assert.equal('privateTransportEnabled' in JSON.parse(stored.get(SETTINGS_KEY)).state, false)
  assert.equal('privateTransportGroups' in JSON.parse(stored.get(SETTINGS_KEY)).state, false)
})

test('saving a routing choice answers without waiting for the Worker to take the send timeout', async t => {
  stubExtensionStorage(t)
  // The Worker applies the timeout after the wallet's running operation, here a sync batch.
  const syncBatches = []
  const closed = []
  const opened = []
  const settings = createTransportRoutingSettings({
    applySendTimeout: () => new Promise(resolve => syncBatches.push(resolve)),
    reloadWalletConnections: async () => {},
    openTunnel: async () => {
      opened.push('opened')
      throw new Error('no offscreen document')
    },
    closeTunnel: async () => {
      closed.push('closed')
      throw new Error('no offscreen document')
    }
  })
  const settle = () => new Promise(resolve => setImmediate(resolve))

  // Turning the main switch on turns every group on with it.
  assert.deepEqual(await settings.setEnabled(true), {
    providerId: 'first',
    enabled: true,
    groups: ALL_GROUPS
  })
  await settle()
  assert.equal(syncBatches.length, 1)
  // Turning private routing on starts the tunnel; a failure to do so does not fail the save.
  assert.deepEqual(opened, ['opened'])
  assert.deepEqual(closed, [])

  // A group without the broadcast or its transaction lookup never involves the Worker.
  assert.equal((await settings.setGroup('history', false)).groups.history, false)
  assert.equal((await settings.setGroup('estimate', false)).groups.estimate, false)
  await settle()
  assert.equal(syncBatches.length, 1)

  // Saves that land while the Worker is busy are answered at once and share one later update.
  assert.equal((await settings.setGroup('broadcast', true)).groups.broadcast, true)
  const routing = await settings.setGroup('broadcast', false)
  assert.equal(routing.groups.broadcast, false)
  await settle()
  assert.equal(syncBatches.length, 1)
  syncBatches[0]()
  await settle()
  assert.equal(syncBatches.length, 2)
  syncBatches[1]()
  await settle()
  assert.equal(syncBatches.length, 2)

  // Turning Transport off drops the tunnel; a failure to do so does not fail the save.
  assert.equal((await settings.setEnabled(false)).enabled, false)
  await settle()
  assert.deepEqual(closed, ['closed'])
  assert.equal(syncBatches.length, 3)
  // Turning Transport off leaves the saved groups as they are.
  assert.deepEqual(await readTransportRouting(), { ...routing, enabled: false })
})

test('the wallets are rebuilt only when a saved choice starts or stops routing', async t => {
  stubExtensionStorage(t)
  let reloads = 0
  const settings = createTransportRoutingSettings({
    applySendTimeout: async () => {},
    reloadWalletConnections: async () => {
      reloads += 1
    },
    openTunnel: async () => {},
    closeTunnel: async () => {}
  })
  const settle = () => new Promise(resolve => setImmediate(resolve))

  await settings.setEnabled(true)
  await settle()
  assert.equal(reloads, 1)
  // Requests still leave through the tunnel, so the wallets keep the limits they were built with.
  await settings.setGroup('history', false)
  await settings.setGroup('estimate', false)
  await settle()
  assert.equal(reloads, 1)
  // The last routed group: nothing leaves through the tunnel any more.
  await settings.setGroup('broadcast', false)
  await settle()
  assert.equal(reloads, 2)
  await settings.setEnabled(false)
  await settle()
  assert.equal(reloads, 2)
})

test('routing preference messages enforce their runtime contract and sender boundary', () => {
  const extensionId = 'abcdefghijklmnopabcdefghijklmnop'
  const page = { id: extensionId, url: `chrome-extension://${extensionId}/index.html` }
  const offscreen = {
    id: extensionId,
    url: `chrome-extension://${extensionId}/src/offscreen/index.html`
  }
  const read = { type: 'GET_TRANSPORT_PRIVATE_BROADCAST_ENABLED' }
  const write = { type: 'SET_TRANSPORT_PRIVATE_BROADCAST_ENABLED', enabled: true }
  assert.deepEqual(parseTrustedExtensionRuntimeMessage(read), read)
  assert.deepEqual(parseTrustedExtensionRuntimeMessage(write), write)
  // The offscreen tunnel host asks before each broadcast; only pages may change the setting.
  assert.equal(isTrustedRuntimeMessageSender(read.type, page, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(read.type, offscreen, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(write.type, page, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(write.type, offscreen, extensionId), false)
  const change = { type: 'SET_TRANSPORT_PROVIDER', providerId: 'second' }
  assert.deepEqual(parseTrustedExtensionRuntimeMessage(change), change)
  assert.equal(isTrustedRuntimeMessageSender(change.type, page, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(change.type, offscreen, extensionId), false)
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...change, providerId: 'missing' }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...write, enabled: 'true' }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ type: write.type }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...read, unexpected: true }))

  const group = { type: 'SET_TRANSPORT_ROUTE_GROUP', group: 'broadcast', enabled: false }
  assert.deepEqual(parseTrustedExtensionRuntimeMessage(group), group)
  assert.equal(isTrustedRuntimeMessageSender(group.type, page, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(group.type, offscreen, extensionId), false)
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...group, group: 'everything' }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...group, enabled: 'false' }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ type: group.type, enabled: true }))
})

test('the offscreen document accepts only a definite answer from the background', async t => {
  const originalChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = originalChrome
  })
  const answer = response => {
    globalThis.chrome = {
      runtime: {
        async sendMessage(message) {
          assert.deepEqual(message, { type: 'GET_TRANSPORT_PRIVATE_BROADCAST_ENABLED' })
          return response
        }
      }
    }
  }
  const valid = { providerId: 'first', enabled: true, groups: { ...ALL_GROUPS, history: false } }
  for (const choice of [valid, { ...valid, enabled: false, groups: ALL_GROUPS }]) {
    answer({ success: true, ...choice })
    assert.deepEqual(await readTransportRoutingFromBackground(), choice)
  }
  const reply = { success: true, ...valid }
  for (const invalid of [
    undefined,
    { ...reply, success: false },
    { ...reply, providerId: '' },
    { ...reply, enabled: undefined },
    { ...reply, enabled: 'true' },
    { ...reply, groups: undefined },
    { ...reply, groups: { broadcast: true } },
    { ...reply, groups: { ...ALL_GROUPS, broadcast: 0 } }
  ]) {
    answer(invalid)
    await assert.rejects(readTransportRoutingFromBackground())
  }
})

test('provider sessions survive worker restarts but rotate on reset and browser restart', async t => {
  const local = stubExtensionStorage(t)
  const stored = new Map()
  chrome.storage.session = {
    async get(key) {
      return { [key]: stored.get(key) }
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) stored.set(key, value)
    }
  }
  const service = createTransportRoutingSettings()
  const [first, concurrent] = await Promise.all([
    service.getSession('first', false),
    service.getSession('first', false)
  ])
  assert.ok(first.storagePassphrase && first.storagePassphrase === concurrent.storagePassphrase)
  const restarted = createTransportRoutingSettings()
  assert.ok((await restarted.getSession('first', false)).clientId === first.clientId)
  assert.ok(
    (await restarted.getSession('second', false)).storagePassphrase !== first.storagePassphrase
  )
  const rotated = await restarted.getSession('first', true)
  assert.ok(
    rotated.clientId !== first.clientId && rotated.storagePassphrase !== first.storagePassphrase
  )
  stored.clear()
  assert.ok(
    (await restarted.getSession('first', false)).storagePassphrase !== rotated.storagePassphrase
  )
  chrome.storage.session.set = async () => {
    throw new Error('storage unavailable')
  }
  await assert.rejects(restarted.getSession('first', true), /storage unavailable/)
  assert.equal(local.size, 0)
})

test('prewarm destinations from the background are validated before use', async t => {
  const originalChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = originalChrome
  })
  const answer = response => {
    globalThis.chrome = {
      runtime: {
        async sendMessage(message) {
          assert.deepEqual(message, { type: 'GET_TRANSPORT_PREWARM_ORIGINS' })
          return response
        }
      }
    }
  }
  answer({ success: true, origins: ['https://node.example/path', 'http://plain.example'] })
  assert.deepEqual(await readTransportPrewarmOriginsFromBackground(), ['https://node.example'])
  answer({ success: true, origins: [] })
  assert.deepEqual(await readTransportPrewarmOriginsFromBackground(), [])
  for (const invalid of [undefined, { success: false }, { success: true, origins: 'https://a' }]) {
    answer(invalid)
    await assert.rejects(readTransportPrewarmOriginsFromBackground())
  }
})

test('only the offscreen document may request sessions and prewarm destinations', () => {
  const extensionId = 'abcdefghijklmnopabcdefghijklmnop'
  const page = { id: extensionId, url: `chrome-extension://${extensionId}/index.html` }
  const offscreen = {
    id: extensionId,
    url: `chrome-extension://${extensionId}/src/offscreen/index.html`
  }
  const session = { type: 'GET_TRANSPORT_SESSION', providerId: 'first', reset: false }
  for (const message of [{ type: 'GET_TRANSPORT_PREWARM_ORIGINS' }, session]) {
    assert.deepEqual(parseTrustedExtensionRuntimeMessage(message), message)
    assert.equal(isTrustedRuntimeMessageSender(message.type, offscreen, extensionId), true)
    assert.equal(isTrustedRuntimeMessageSender(message.type, page, extensionId), false)
  }
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...session, providerId: 'missing' }))
})

test('ZeroIndexer sends wait for the tunnel only while private routing is on', async t => {
  stubExtensionStorage(t)
  const routed = { sendTimeoutMs: PRIVATE_TRANSPORT.zeroIndexerSendTimeoutMs }
  assert.deepEqual(await transportSendTimeout(), {})
  await writeTransportPrivateBroadcastEnabled(true)
  assert.deepEqual(await transportSendTimeout(), routed)
  await writeTransportRouteGroup('estimate', false)
  assert.deepEqual(await transportSendTimeout(), routed)
  await writeTransportRouteGroup('broadcast', false)
  assert.deepEqual(await transportSendTimeout(), {})
  await writeTransportRouteGroup('broadcast', true)
  assert.deepEqual(await transportSendTimeout(), routed)
})
