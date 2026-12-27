import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  WorkerInitializationCancelledError,
  ZcashWorkerClient
} from '../../../src/infrastructure/worker/client.ts'
import { DedupPromise } from '../../../src/lib/async-utils.ts'

test('a cancelled worker init cannot mark its replacement ready or prevent another lock', async () => {
  const client = Object.create(ZcashWorkerClient.prototype)
  client.environment = 'offscreen'
  client.walletId = 'wallet-a'
  client.initDedup = new DedupPromise()
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  client.request = () => first.promise
  const cancelled = assert.rejects(
    client.init('mainnet', 'https://example.invalid'),
    WorkerInitializationCancelledError
  )
  client.abortPendingInit()
  client.request = () => second.promise
  const replacement = client.init('mainnet', 'https://example.invalid')
  await cancelled
  first.resolve(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(client.getInitStatus(), { isInitialized: false, isLoading: true })

  client.abortPendingInit()
  second.resolve(true)
  await assert.rejects(replacement, WorkerInitializationCancelledError)
  assert.deepEqual(client.getInitStatus(), { isInitialized: false, isLoading: false })
})

// Reset must reach an offscreen runtime even when this client never initialized it.
test('forced strict reset propagates failure, preserves retry state, and clears it after success', async () => {
  const client = Object.create(ZcashWorkerClient.prototype)
  const failure = new Error('Offscreen reset failed')
  let attempts = 0
  let aborted = 0
  let readinessReset = 0
  client.walletId = 'wallet-a'
  client.environment = 'extension'
  client.isInitialized = false
  client.dbKey = 'mainnet_wallet-a'
  client.dbBytes = new Uint8Array([1])
  client.initDedup = {
    abort() {
      aborted++
    }
  }
  client.accountReady = {
    reset() {
      readinessReset++
    }
  }
  client.request = async (method, payload) => {
    if (method === 'wallet.reconcile') {
      assert.equal(payload.walletId, 'wallet-a')
      assert.equal(payload.force, true)
      return true
    }
    assert.equal(method, 'wallet.reset')
    assert.deepEqual(payload, { walletId: 'wallet-a' })
    if (++attempts === 1) throw failure
    return true
  }

  await assert.rejects(client.reset({ force: true, strict: true }), error => error === failure)
  assert.equal(client.dbKey, 'mainnet_wallet-a')
  assert.deepEqual([...client.dbBytes], [1])
  assert.equal(aborted, 0)
  assert.equal(readinessReset, 0)

  await client.reset({ force: true, strict: true })
  assert.equal(attempts, 2)
  assert.equal(client.dbKey, undefined)
  assert.equal(client.dbBytes, undefined)
  assert.equal(aborted, 1)
  assert.equal(readinessReset, 1)
})
