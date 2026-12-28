import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  handleExtensionUpdateMessage,
  initializeExtensionUpdates
} from '../../../src/background/surface/extension-update.ts'
import {
  parseProductReleaseNotesManifest,
  parseProductReleases
} from '../../../src/core/extension-update/release-notes.ts'
import {
  parseExtensionUpdateState,
  selectExtensionUpdateNotes
} from '../../../src/core/extension-update/policy.ts'
import {
  requestExtensionUpdateApply,
  requestExtensionUpdateCheck
} from '../../../src/services/extension-update/client.ts'

const packageJson = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')
)
const extensionVersion = packageJson.version.split('-')[0]
const releaseNotes = JSON.parse(
  readFileSync(new URL('../../../../web/public/changelog.json', import.meta.url), 'utf8')
)

it.describe('Product release notes', () => {
  it('match the extension version and schema', () => {
    assert.deepEqual(parseProductReleaseNotesManifest(releaseNotes, extensionVersion), {
      version: extensionVersion,
      changes: releaseNotes.releases[extensionVersion].changes
    })
  })

  it('rejects malformed or unsafe release notes', () => {
    const invalidEntries = [
      [undefined, /were not found/],
      [{ changes: ['Update'], internalNotes: 'Private' }, /unknown fields/],
      [{ changes: [] }, /at least one item/],
      [{ changes: ['x'.repeat(121)] }, /at most 120 characters/],
      [{ changes: Array(9).fill('Update') }, /at most 8 items/],
      [{ changes: ['Update'], notifyUpdate: 'yes' }, /notifyUpdate must be a boolean/]
    ]
    for (const [entry, error] of invalidEntries) {
      const manifest = { schemaVersion: 1, releases: { '1.0.1': entry } }
      assert.throws(() => parseProductReleaseNotesManifest(manifest, '1.0.1'), error)
    }
  })
})

it.describe('Downloaded release notes', () => {
  const releases = parseProductReleases({
    schemaVersion: 1,
    releases: {
      '1.0.8': { changes: ['Ordinary release'] },
      '1.0.9': { changes: ['Earlier release'], notifyUpdate: true },
      '1.0.10': { changes: ['Important release'], notifyUpdate: true },
      '1.0.11': { changes: ['Skipped ordinary release'], notifyUpdate: false },
      '1.0.12': { changes: ['Latest release'] }
    }
  })

  it('includes the downloaded release and intervening milestones in numeric order', () => {
    assert.deepEqual(selectExtensionUpdateNotes(releases, '1.0.7', '1.0.12'), [
      { version: '1.0.12', changes: ['Latest release'] },
      { version: '1.0.10', changes: ['Important release'] },
      { version: '1.0.9', changes: ['Earlier release'] }
    ])
  })

  it('excludes installed and future milestones, including when downloaded notes are missing', () => {
    assert.deepEqual(selectExtensionUpdateNotes(releases, '1.0.7', '1.0.8'), [
      { version: '1.0.8', changes: ['Ordinary release'] }
    ])
    assert.deepEqual(selectExtensionUpdateNotes(releases, '1.0.9', '1.0.13'), [
      { version: '1.0.10', changes: ['Important release'] }
    ])
    assert.deepEqual(selectExtensionUpdateNotes(releases, '1.0.12', '1.0.13'), [])
  })

  it('returns no notes for an equal or older version', () => {
    assert.deepEqual(selectExtensionUpdateNotes(releases, '1.0.12', '1.0.12'), [])
    assert.deepEqual(selectExtensionUpdateNotes(releases, '1.0.12', '1.0.11'), [])
  })
})

it('normalizes legacy downloads, discards stale states and ignores corrupt cached notes', () => {
  const available = { status: 'available', version: '1.0.28', detectedAt: 1 }
  const parse = overrides => parseExtensionUpdateState({ ...available, ...overrides }, '1.0.27')
  assert.deepEqual(parse({}), available)
  assert.deepEqual(parse({ status: 'detected' }), available)
  assert.equal(parse({ status: 'installed' }), null)
  assert.equal(parse({ version: '../1.0.28' }), null)
  assert.equal(parse({ status: 'detected', version: 'invalid' }), null)
  assert.equal(parse({ version: '1.0.27' }), null)
  assert.deepEqual(
    parse({ releaseNotes: [{ version: available.version, changes: [{}] }] }),
    available
  )
})

function setupUpdates(context) {
  const listeners = {}
  const storage = {}
  const store = { status: 'no_update', version: '1.0.29' }
  const installed = { version: '1.0.28' }
  const releases = {
    '9.0.0': { changes: [] },
    '1.0.28': { changes: ['Installed'] }
  }
  const originalChrome = globalThis.chrome
  const originalEnabled = globalThis.__EXTENSION_UPDATES_ENABLED__
  context.after(() => {
    if (originalEnabled === undefined) delete globalThis.__EXTENSION_UPDATES_ENABLED__
    else globalThis.__EXTENSION_UPDATES_ENABLED__ = originalEnabled
    if (originalChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = originalChrome
  })
  const fetchManifest = context.mock.method(globalThis, 'fetch', async () =>
    Response.json({ schemaVersion: 1, releases })
  )
  const requestUpdateCheck = context.mock.fn(async () => store)
  const reload = context.mock.fn()
  globalThis.__EXTENSION_UPDATES_ENABLED__ = true
  globalThis.chrome = {
    runtime: {
      id: 'noir',
      getManifest: () => installed,
      requestUpdateCheck,
      reload,
      onUpdateAvailable: { addListener: listener => (listeners.available = listener) },
      onInstalled: { addListener: listener => (listeners.installed = listener) },
      onStartup: { addListener: listener => (listeners.startup = listener) }
    },
    storage: {
      local: {
        get: async key => ({ [key]: storage[key] }),
        set: async values => {
          Object.assign(storage, values)
        },
        remove: async key => {
          delete storage[key]
        }
      }
    }
  }
  initializeExtensionUpdates()
  const page = { id: 'noir', url: 'chrome-extension://noir/index.html' }
  const send = (message, sender = page, canRestart = () => true) =>
    new Promise(resolve => {
      assert.equal(handleExtensionUpdateMessage(message, sender, resolve, canRestart), true)
    })
  globalThis.chrome.runtime.sendMessage = message => send(message)
  return {
    listeners,
    storage,
    installed,
    store,
    releases,
    fetchManifest,
    requestUpdateCheck,
    reload,
    send,
    refresh: () => send({ type: 'REFRESH_EXTENSION_UPDATE' }),
    check: requestExtensionUpdateCheck,
    apply: requestExtensionUpdateApply
  }
}

it('limits automatic checks to six hours and shares concurrent manual store requests', async context => {
  const { listeners, storage, releases, fetchManifest, requestUpdateCheck, refresh, check } =
    setupUpdates(context)
  listeners.startup()
  await refresh()
  await refresh()
  assert.equal(fetchManifest.mock.callCount(), 1)
  assert.equal(requestUpdateCheck.mock.callCount(), 0)
  assert.deepEqual(await check(), { status: 'current' })
  releases['1.0.29'] = { changes: ['Update'] }
  storage.extension_update_last_check = Date.now() - 6 * 60 * 60 * 1000
  await Promise.all([refresh(), refresh()])
  assert.equal(requestUpdateCheck.mock.callCount(), 2)
  assert.deepEqual(await Promise.all([check(), check()]), [
    { status: 'waiting' },
    { status: 'waiting' }
  ])
  assert.equal(requestUpdateCheck.mock.callCount(), 3)
  fetchManifest.mock.mockImplementationOnce(async () => Response.error())
  assert.deepEqual(await check(), { status: 'failed' })
})

it('does not repeat a manual store check when a slower automatic lookup finishes', async context => {
  const { fetchManifest, requestUpdateCheck, store, refresh, check } = setupUpdates(context)
  const requested = Promise.withResolvers()
  const pending = Promise.withResolvers()
  fetchManifest.mock.mockImplementationOnce(() => {
    requested.resolve()
    return pending.promise
  })
  const automatic = refresh()
  await requested.promise
  store.status = 'throttled'
  assert.deepEqual(await check(), { status: 'throttled' })
  pending.resolve(
    Response.json({ schemaVersion: 1, releases: { '1.0.29': { changes: ['Update'] } } })
  )
  assert.deepEqual(await automatic, { success: true })
  assert.equal(requestUpdateCheck.mock.callCount(), 1)
})

it('refreshes ordinary release notes and keeps the last valid revision on remote errors', async context => {
  const { listeners, releases, storage, refresh, fetchManifest } = setupUpdates(context)
  const version = '1.0.29'
  releases[version] = { changes: ['Update'], notifyUpdate: false }
  await listeners.available({ version })
  assert.deepEqual(storage.extension_update_notice.releaseNotes, [{ version, changes: ['Update'] }])
  releases[version].changes = ['Revised']
  await refresh()
  const revised = [{ version, changes: ['Revised'] }]
  assert.deepEqual(storage.extension_update_notice.releaseNotes, revised)
  releases[version].changes = []
  delete storage.extension_update_last_check
  assert.deepEqual(await refresh(), { success: true })
  assert.deepEqual(storage.extension_update_notice.releaseNotes, revised)
  fetchManifest.mock.mockImplementationOnce(async () => Response.error())
  delete storage.extension_update_last_check
  assert.deepEqual(await refresh(), { success: false })
  assert.deepEqual(storage.extension_update_notice.releaseNotes, revised)
})

it('only restarts the latest download from a trusted page and clears it after install', async context => {
  const {
    store,
    storage,
    listeners,
    installed,
    releases,
    fetchManifest,
    reload,
    send,
    check,
    apply
  } = setupUpdates(context)
  store.status = 'update_available'
  assert.deepEqual(await check(), { status: 'preparing' })
  assert.equal(storage.extension_update_notice, undefined)
  assert.deepEqual(await apply(store.version), { status: 'unavailable' })
  releases[store.version] = { changes: ['Previous download'] }
  await listeners.available({ version: store.version })
  fetchManifest.mock.mockImplementationOnce(async () => Response.error())
  const latest = '1.0.29.1'
  await listeners.available({ version: latest })
  await listeners.available({ version: store.version })
  assert.equal(storage.extension_update_notice.version, latest)
  assert.equal(storage.extension_update_notice.releaseNotes, undefined)
  assert.deepEqual(await check(), { status: 'ready' })
  assert.deepEqual(await apply(store.version), { status: 'unavailable' })
  const restart = { type: 'APPLY_EXTENSION_UPDATE', version: latest }
  assert.deepEqual(await send(restart, { id: 'noir', url: 'https://example.com/' }), {
    status: 'failed'
  })
  assert.deepEqual(await send({ ...restart, extra: true }), { status: 'failed' })
  assert.deepEqual(
    await send(restart, { id: 'noir', url: 'chrome-extension://noir/index.html', frameId: 1 }),
    { status: 'failed' }
  )
  assert.deepEqual(await send(restart, undefined, () => false), { status: 'unavailable' })
  assert.equal(reload.mock.callCount(), 0)
  assert.deepEqual(await apply(latest), { status: 'restarting' })
  assert.equal(reload.mock.callCount(), 1)
  installed.version = latest
  await listeners.installed({ reason: 'update' })
  assert.equal(storage.extension_update_notice, undefined)
})

it('shows bundled notes for a downloaded version when the remote changelog is unavailable', async context => {
  const { listeners, storage, fetchManifest, installed } = setupUpdates(context)
  installed.version = '1.0.0'
  fetchManifest.mock.mockImplementationOnce(async () => Response.error())
  await listeners.available({ version: extensionVersion })
  assert.deepEqual(storage.extension_update_notice.releaseNotes[0], {
    version: extensionVersion,
    changes: releaseNotes.releases[extensionVersion].changes
  })
})
