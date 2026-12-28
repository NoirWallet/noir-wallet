import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  deleteFourMemeStatus,
  readFourMemeStatus,
  writeFourMemeStatus
} from '../../../src/background/four-meme/store.ts'

function withChromeStorage(run) {
  const originalChrome = globalThis.chrome
  const stored = new Map()
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (key === null) {
            return Object.fromEntries(stored)
          }
          if (Array.isArray(key)) {
            return Object.fromEntries(key.map(item => [item, stored.get(item)]))
          }
          return { [key]: stored.get(key) }
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) stored.set(key, value)
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) stored.delete(key)
        }
      }
    }
  }
  return Promise.resolve()
    .then(() => run(stored))
    .finally(() => {
      globalThis.chrome = originalChrome
    })
}

test('deleting a Gas Station wait clears the Shield request record', async () => {
  await withChromeStorage(async () => {
    await writeFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', {
      status: 'awaiting-gas',
      referenceId: 'order-1',
      requestId: 'shield-1'
    })
    assert.equal(
      (await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1', 'shield-1'))
        ?.status,
      'awaiting-gas'
    )
    assert.equal(
      (await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1'))?.status,
      'awaiting-gas'
    )

    await deleteFourMemeStatus(
      'mainnet',
      'wallet-1',
      'account-1',
      'shield',
      'order-1',
      'shield-1'
    )

    assert.equal(
      await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1', 'shield-1'),
      null
    )
    assert.equal(
      await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1'),
      null
    )
  })
})

test('deleting one Shield request leaves a later request record in place', async () => {
  await withChromeStorage(async () => {
    await writeFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', {
      status: 'awaiting-gas',
      referenceId: 'order-1',
      requestId: 'shield-1'
    })
    await writeFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', {
      status: 'bridging',
      referenceId: 'order-1',
      requestId: 'shield-2'
    })

    await deleteFourMemeStatus(
      'mainnet',
      'wallet-1',
      'account-1',
      'shield',
      'order-1',
      'shield-1'
    )

    assert.equal(
      await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1', 'shield-1'),
      null
    )
    assert.equal(
      (await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1', 'shield-2'))
        ?.status,
      'bridging'
    )
    assert.equal(
      (await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1'))?.requestId,
      'shield-2'
    )
  })
})

test('status records keep the Omni Trade report id', async () => {
  await withChromeStorage(async () => {
    await writeFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'unshield', {
      status: 'confirming',
      referenceId: 'order-1',
      requestId: 'unshield-1',
      transactionHash: 'e644e243bed4790cdcf69aa022ab8b29513f5487fa9f66f8cc9be555e4764f2f',
      reportRecordId: '1739785',
      depositAddress: 't1fc2ms67Pzw4V5eVdTQbrX1DfnZdTXJ8s6',
      amount: '0.002',
      estimatedOut: '1800000000000000'
    })
    const stored = await readFourMemeStatus(
      'mainnet',
      'wallet-1',
      'account-1',
      'unshield',
      'order-1',
      'unshield-1'
    )
    assert.equal(stored?.reportRecordId, '1739785')
    assert.equal(stored?.depositAddress, 't1fc2ms67Pzw4V5eVdTQbrX1DfnZdTXJ8s6')
    assert.equal(stored?.amount, '0.002')
    assert.equal(stored?.estimatedOut, '1800000000000000')
  })
})
