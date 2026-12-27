import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getZcashChainId } from '../../../src/core/chains/registry/index.ts'

function installStorage(t, local) {
  const originalChrome = globalThis.chrome
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  let tail = Promise.resolve()
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name, operation) => {
        const result = tail.then(operation)
        tail = result.catch(() => {})
        return result
      }
    }
  })
  globalThis.chrome = {
    storage: {
      local,
      session: local,
      onChanged: { addListener: () => {}, removeListener: () => {} }
    }
  }

  t.after(() => {
    globalThis.chrome = originalChrome
    if (originalLocks === undefined) delete navigator.locks
    else Object.defineProperty(navigator, 'locks', originalLocks)
  })
}

test('address book retries a failed storage read before importing legacy contacts', async t => {
  let failRead = false
  let legacyReads = 0
  installStorage(t, {
    get: async key => {
      if (key === 'address_book_v2' && failRead) throw new Error('Storage unavailable')
      if (key === 'wallet_contacts') legacyReads += 1
      return {}
    },
    set: async () => {},
    remove: async () => {}
  })
  const { initializeAddressBook, useAddressBookStore } =
    await import('../../../src/store/address-book-store.ts')
  await useAddressBookStore.persist.rehydrate()
  failRead = true

  await assert.rejects(initializeAddressBook(), /Storage unavailable/)
  assert.equal(legacyReads, 0)

  failRead = false
  await initializeAddressBook()
  assert.equal(legacyReads, 1)
  assert.notEqual(useAddressBookStore.getState().legacyMigration, null)
})

test('edits from separate pages retain other contacts and never restore a deletion', async t => {
  const data = {}
  installStorage(t, {
    get: async key => ({ [key]: data[key] }),
    set: async patch => {
      await new Promise(resolve => setImmediate(resolve))
      Object.assign(data, patch)
    }
  })
  const a = await import('../../../src/store/address-book-store.ts?first')
  const b = await import('../../../src/store/address-book-store.ts?second')
  await Promise.all([a.initializeAddressBook(), b.initializeAddressBook()])
  const chain = {
    network: 'mainnet',
    networkName: 'Zcash',
    chainFamily: 'zcash',
    chainId: getZcashChainId('mainnet')
  }
  const first = a.useAddressBookStore.getState()
  const second = b.useAddressBookStore.getState()
  const [alice, bob] = await Promise.all([
    first.addContact({ ...chain, name: 'Alice', address: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F' }),
    second.addContact({ ...chain, name: 'Bob', address: 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML' })
  ])
  const names = () => JSON.parse(data[a.ADDRESS_BOOK_STORAGE_KEY]).state.contacts.map(c => c.name)
  assert.deepEqual(names(), ['Alice', 'Bob'])
  await first.removeContact(alice.id)
  await second.renameContact(bob.id, 'Robert')
  assert.deepEqual(names(), ['Robert'])
})
