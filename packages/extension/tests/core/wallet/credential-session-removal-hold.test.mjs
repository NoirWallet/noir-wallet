import assert from 'node:assert/strict'
import { after, test } from 'node:test'

const DESCRIPTOR_KEY = 'keyring_session_descriptor'
const sessionValues = new Map()

function descriptor(credentialGenerationId) {
  return {
    schemaVersion: 1,
    globalUnlockEpoch: 'epoch-1',
    offscreenInstanceId: 'offscreen-1',
    unlockedCredentials: [{ keyDomainId: 'wallet-1', credentialGenerationId }],
    startedAt: 10,
    lastUserActivityAt: 10
  }
}

globalThis.location = { href: 'chrome-extension://test/index.html', pathname: '/index.html' }
const originalLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
Object.defineProperty(globalThis.navigator, 'locks', {
  configurable: true,
  value: { request: async (_name, operation) => operation() }
})
globalThis.chrome = {
  storage: {
    local: {
      async get() {
        return {}
      },
      async set() {},
      async remove() {}
    },
    session: {
      async get(key) {
        if (typeof key === 'string') {
          return sessionValues.has(key) ? { [key]: sessionValues.get(key) } : {}
        }
        return {}
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) sessionValues.set(key, value)
      },
      async remove(key) {
        for (const item of Array.isArray(key) ? key : [key]) sessionValues.delete(item)
      }
    },
    onChanged: { addListener() {} }
  },
  runtime: {
    id: 'test',
    getURL: path => `chrome-extension://test${path}`,
    lastError: undefined,
    sendMessage(_message, callback) {
      callback?.({ result: true })
    }
  },
  offscreen: {
    async hasDocument() {
      return true
    },
    async createDocument() {}
  }
}

const [{ CredentialSessionCoordinator }, { credentialLifecycle }] = await Promise.all([
  import('../../../src/background/wallet/credential-session.ts'),
  import('../../../src/background/wallet/credential-lifecycle.ts')
])

after(() => {
  if (originalLocks === undefined) delete globalThis.navigator.locks
  else Object.defineProperty(globalThis.navigator, 'locks', originalLocks)
  delete globalThis.chrome
  delete globalThis.location
})

async function storedDescriptor() {
  return (await chrome.storage.session.get(DESCRIPTOR_KEY))[DESCRIPTOR_KEY]
}

test('concurrent session checks share attestation only until a lock is queued', async context => {
  const session = new CredentialSessionCoordinator()
  const current = descriptor('generation-1')
  await chrome.storage.session.set({ [DESCRIPTOR_KEY]: current })
  const inventory = context.mock.method(
    credentialLifecycle,
    'getActiveCredentialSessionDescriptorInventory',
    async () => ({
      softwareCredentials: current.unlockedCredentials,
      hardwareCredentialCount: 0
    })
  )
  context.mock.method(chrome.runtime, 'sendMessage', (message, callback) => {
    callback({ result: message.method === 'session.attest' ? current : true })
  })
  const first = session.hasUnlockSession()
  const second = session.hasUnlockSession()
  const lock = session.lock()
  const afterLock = session.hasUnlockSession()
  assert.deepEqual(await Promise.all([first, second, lock, afterLock]), [
    true,
    true,
    undefined,
    false
  ])
  assert.equal(inventory.mock.callCount(), 1)
  await chrome.storage.session.set({ [DESCRIPTOR_KEY]: current })
  assert.equal(await session.hasUnlockSession(), true)
  assert.equal(inventory.mock.callCount(), 2)
  await session.lock()
})

test('a credential rotation hold keeps a mismatched session, and lock still clears it', async t => {
  t.mock.method(credentialLifecycle, 'getActiveCredentialSessionDescriptorInventory', async () => ({
    softwareCredentials: [{ keyDomainId: 'wallet-1', credentialGenerationId: 'generation-2' }],
    hardwareCredentialCount: 0
  }))

  const mismatched = new CredentialSessionCoordinator()
  await chrome.storage.session.set({ [DESCRIPTOR_KEY]: descriptor('generation-1') })
  assert.equal(await mismatched.hasUnlockSession(), false)
  assert.equal(await storedDescriptor(), undefined)

  const held = new CredentialSessionCoordinator()
  await chrome.storage.session.set({ [DESCRIPTOR_KEY]: descriptor('generation-1') })
  held.holdDescriptorRemoval()
  try {
    assert.equal(await held.hasUnlockSession(), true)
    assert.deepEqual(await storedDescriptor(), descriptor('generation-1'))
  } finally {
    held.releaseDescriptorRemoval()
  }

  const locked = new CredentialSessionCoordinator()
  await chrome.storage.session.set({ [DESCRIPTOR_KEY]: descriptor('generation-1') })
  locked.holdDescriptorRemoval()
  try {
    await locked.lock()
    assert.equal(await storedDescriptor(), undefined)
  } finally {
    locked.releaseDescriptorRemoval()
  }

  assert.throws(
    () => new CredentialSessionCoordinator().releaseDescriptorRemoval(),
    /hold is not active/
  )
})
