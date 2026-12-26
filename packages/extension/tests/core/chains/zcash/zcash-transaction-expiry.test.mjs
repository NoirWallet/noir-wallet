import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertBonsaiExpiryReady,
  resolveOneClickExpiryDeltaBlocks
} from '../../../../src/core/zcash/transaction-expiry.ts'
import { ZcashSyncRequiredError } from '../../../../src/core/zcash/transfer-result.ts'

test('Bonsai tolerates one new block but never compensates for a stale wallet or primary', () => {
  const tip = 3_521_041
  const summary = { chain_tip_height: tip, fully_scanned_height: tip }
  assert.doesNotThrow(() => assertBonsaiExpiryReady(summary, tip + 1))
  assert.doesNotThrow(() => assertBonsaiExpiryReady(summary, tip - 1))
  assert.throws(() => assertBonsaiExpiryReady(summary, tip + 2), ZcashSyncRequiredError)
  assert.throws(() => assertBonsaiExpiryReady(summary, tip - 2), ZcashSyncRequiredError)
})

test('Bonsai requires a fully scanned wallet and verifiable tip readings', () => {
  const tip = 3_521_041
  const summary = { chain_tip_height: tip, fully_scanned_height: tip }
  for (const input of [
    [null, tip],
    [{ ...summary, fully_scanned_height: tip - 1 }, tip],
    [{ ...summary, fully_scanned_height: tip + 1 }, tip],
    [summary, NaN],
    [summary, tip - 0.5],
    [{ chain_tip_height: 0, fully_scanned_height: 0 }, 1]
  ]) {
    assert.throws(() => assertBonsaiExpiryReady(...input), ZcashSyncRequiredError)
  }
})

test('one-click expiry covers a stale wallet tip without lengthening current transactions', () => {
  assert.equal(resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_041, 5), 5)
  assert.equal(resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_048, 5), 12)
  assert.equal(resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_076, 5), 40)
  assert.equal(resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_041, 120), 120)
  assert.equal(resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_042, 120), 121)
  assert.equal(resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_076, 120), 155)
})

test('one-click send waits for sync when the wallet tip cannot support bounded expiry', () => {
  assert.throws(
    () => resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_077, 5),
    ZcashSyncRequiredError
  )
  assert.throws(() => resolveOneClickExpiryDeltaBlocks(0, 3_521_048, 5), ZcashSyncRequiredError)
  assert.throws(
    () => resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_077, 120),
    ZcashSyncRequiredError
  )
  assert.throws(() => resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_041, 0), /Invalid/)
  assert.throws(() => resolveOneClickExpiryDeltaBlocks(3_521_041, 3_521_041, 121), /Invalid/)
})
