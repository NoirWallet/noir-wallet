import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  NEAR_LEDGER_KEY_SESSION_TTL_MS,
  clearNearLedgerKeySession,
  nearLedgerKeyErrorMessage,
  openNearLedgerKeyTab,
  parseNearLedgerKeyRequest,
  parseNearLedgerKeyResult,
  readNearLedgerKeyRequest,
  readNearLedgerKeySessionId,
  subscribeNearLedgerKeyTab
} from '../../../src/lib/near-ledger-key-tab.ts'

const PASSWORD = 's3cret-password'
const PUBLIC_KEY = 'ed25519:3StNUx6QwKCgDxygKPgFXhuaz5TVpy3t3WFg6Q9h7j2D'

test('a Ledger key session keeps the password out of the URL, errors, and popup result', async () => {
  const add = parseNearLedgerKeyRequest({
    purpose: 'add',
    walletId: 'wallet-1',
    accountId: 'account-1',
    accountIndex: 2,
    password: PASSWORD,
    createdAt: Date.now()
  })
  expect(add.purpose).toBe('add')
  expect(add.password).toBe(PASSWORD)
  const imported = parseNearLedgerKeyRequest({
    purpose: 'import',
    walletId: 'wallet-1',
    accountId: 'account-1',
    password: PASSWORD,
    absentPublicKeys: [PUBLIC_KEY],
    createdAt: Date.now()
  })
  expect(imported.purpose === 'import' && imported.absentPublicKeys).toEqual([PUBLIC_KEY])
  for (const value of [
    { ...add, extra: PASSWORD },
    { ...imported, accountIndex: 1 },
    { purpose: 'import', walletId: 'wallet-1', accountId: 'account-1', password: PASSWORD, absentPublicKeys: ['ml-dsa-65:not-a-key'], createdAt: Date.now() },
    { purpose: 'add', walletId: 'wallet-1', accountId: 'account-1', accountIndex: -1, password: PASSWORD, createdAt: Date.now() }
  ]) {
    expect(() => parseNearLedgerKeyRequest(value)).toThrow('Invalid NEAR Ledger key session')
  }
  expect(() => parseNearLedgerKeyResult({ status: 'error', message: PASSWORD, password: PASSWORD })).toThrow(
    'Invalid NEAR Ledger key session'
  )
  expect(nearLedgerKeyErrorMessage(`Ledger failed ${PASSWORD}`, PASSWORD)).toBe('Ledger failed')
  expect(nearLedgerKeyErrorMessage(PASSWORD, PASSWORD)).toBe('Could not complete this request')
  expect(nearLedgerKeyErrorMessage('Ledger failed', PASSWORD)).not.toContain(PASSWORD)

  const storage = new Map()
  const removed = []
  let createdUrl = ''
  const listeners = { changed: [], removed: [] }
  const originalChrome = globalThis.chrome
  globalThis.chrome = {
    runtime: {
      getURL: path => `chrome-extension://wallet/${path}`
    },
    storage: {
      session: {
        async get(keys) {
          const names = Array.isArray(keys) ? keys : [keys]
          return Object.fromEntries(names.map(key => [key, storage.get(key)]))
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) storage.set(key, value)
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            removed.push(key)
            storage.delete(key)
          }
        }
      },
      onChanged: {
        addListener: listener => listeners.changed.push(listener),
        removeListener: listener => {
          const index = listeners.changed.indexOf(listener)
          if (index >= 0) listeners.changed.splice(index, 1)
        }
      }
    },
    tabs: {
      async create(options) {
        createdUrl = options.url
        return { id: 9 }
      },
      onRemoved: {
        addListener: listener => listeners.removed.push(listener),
        removeListener: listener => {
          const index = listeners.removed.indexOf(listener)
          if (index >= 0) listeners.removed.splice(index, 1)
        }
      }
    }
  }

  try {
    const opened = await openNearLedgerKeyTab({
      purpose: 'add',
      walletId: 'wallet-1',
      accountId: 'account-1',
      accountIndex: 2,
      password: PASSWORD
    })
    expect(createdUrl).toBe(
      `chrome-extension://wallet/index.html#/hardware/near-ledger-key?session=${opened.sessionId}`
    )
    expect(createdUrl).not.toContain(PASSWORD)
    expect(readNearLedgerKeySessionId(`?session=${opened.sessionId}`)).toBe(opened.sessionId)
    expect([...storage.values()][0].password).toBe(PASSWORD)
    const stored = await readNearLedgerKeyRequest(opened.sessionId)
    expect(stored?.purpose).toBe('add')
    expect(stored?.password).toBe(PASSWORD)

    let done = 0
    let failure = ''
    const stop = subscribeNearLedgerKeyTab(opened, {
      onDone: () => {
        done += 1
      },
      onError: message => {
        failure = message
      },
      onClosed: () => {
        failure = 'closed'
      }
    })
    listeners.changed[0](
      { [`near_ledger_key_result_${opened.sessionId}`]: { newValue: { status: 'done' } } },
      'session'
    )
    await Promise.resolve()
    expect(done).toBe(1)
    expect(failure).toBe('')
    expect([...storage.values()].some(value => JSON.stringify(value).includes(PASSWORD))).toBe(false)
    stop()
    expect(listeners.changed).toEqual([])

    storage.set(`near_ledger_key_request_${opened.sessionId}`, {
      purpose: 'add',
      walletId: 'wallet-1',
      accountId: 'account-1',
      accountIndex: 2,
      password: PASSWORD,
      createdAt: Date.now() - NEAR_LEDGER_KEY_SESSION_TTL_MS - 1
    })
    await expect(readNearLedgerKeyRequest(opened.sessionId)).resolves.toBeNull()
    expect(storage.has(`near_ledger_key_request_${opened.sessionId}`)).toBe(false)

    storage.clear()
    removed.length = 0
    globalThis.chrome.tabs.create = async () => {
      throw new Error('tab creation failed')
    }
    await expect(
      openNearLedgerKeyTab({
        purpose: 'import',
        walletId: 'wallet-1',
        accountId: 'account-1',
        password: PASSWORD,
        absentPublicKeys: [PUBLIC_KEY]
      })
    ).rejects.toThrow('tab creation failed')
    expect(storage.size).toBe(0)
    expect(JSON.stringify(removed)).not.toContain(PASSWORD)
    await clearNearLedgerKeySession('not-a-session')
  } finally {
    if (originalChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = originalChrome
  }
})
