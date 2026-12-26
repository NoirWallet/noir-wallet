import { test } from 'node:test'
import { expect } from '@playwright/test'

import { ChromeSessionEvmDAppOperationStore } from '../../../src/background/dapp/evm/evm-dapp-operation-store.ts'
import { dappSiteKey } from '../../../src/core/dapp/site-scope.ts'

function storageHarness(initial = {}) {
  const values = { ...initial }
  return {
    values,
    storage: {
      async get(keys) {
        if (keys === null) return { ...values }
        const requested = Array.isArray(keys) ? keys : [keys]
        return Object.fromEntries(
          requested.filter(key => key in values).map(key => [key, values[key]])
        )
      },
      async set(items) {
        Object.assign(values, items)
      },
      async remove(keys) {
        for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]
      }
    }
  }
}

const record = Object.freeze({
  schemaVersion: 1,
  transactionId: 'transaction:evm:dapp-test',
  keyDomainId: 'wallet:test',
  accountId: 'account:test',
  origin: 'https://dapp.example'
})

test('persists dApp operation provenance across service-worker instances and scopes it to Account', async () => {
  for (const origin of [record.origin, dappSiteKey(record.origin, 'https://host.example')]) {
    const { storage } = storageHarness()
    const operation = { ...record, origin }
    await new ChromeSessionEvmDAppOperationStore(storage).put(operation)

    const restored = new ChromeSessionEvmDAppOperationStore(storage)
    const list = () => restored.listForScope(record.keyDomainId, record.accountId)
    await expect(list()).resolves.toEqual([operation])
    await expect(restored.listForScope(record.keyDomainId, 'account:other')).resolves.toEqual([])
    await restored.delete(record.transactionId)
    await expect(list()).resolves.toEqual([])
  }
})

test('rejects forged origins and storage-key mismatches', async () => {
  const harness = storageHarness()
  const store = new ChromeSessionEvmDAppOperationStore(harness.storage)
  await expect(store.put({ ...record, origin: 'chrome-extension://forged' })).rejects.toThrow(
    /origin/i
  )

  const storedKey = `evm_dapp_operation:${encodeURIComponent(record.transactionId)}`
  harness.values[`evm_dapp_operation:${encodeURIComponent('transaction:evm:other')}`] = record
  expect(storedKey).not.toBe(Object.keys(harness.values)[0])
  await expect(store.listForScope('wallet:test', 'account:test')).rejects.toThrow(/key mismatch/i)
})
