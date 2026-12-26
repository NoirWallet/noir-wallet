import test from 'node:test'
import assert from 'node:assert/strict'

import { decideMonitorSignal, isExpiredAtTip } from '../../../src/background/transactions/tx-monitor-policy.ts'

function decide(overrides) {
  return decideMonitorSignal({
    lookup: { status: 'mempool' },
    minConfirmations: 2,
    expired: false,
    confirmedInDb: false,
    ...overrides
  })
}

test('isExpiredAtTip requires tip and expiry past the buffer', () => {
  assert.equal(isExpiredAtTip(null, 100, 5), false)
  assert.equal(isExpiredAtTip(200, undefined, 5), false)
  assert.equal(isExpiredAtTip(200, 0, 1), false)
  assert.equal(isExpiredAtTip(104, 100, 5), false)
  assert.equal(isExpiredAtTip(105, 100, 5), true)
  assert.equal(isExpiredAtTip(110, 100, 5), true)
})

test('confirms once confirmations reach the minimum', () => {
  assert.equal(decide({ lookup: { status: 'confirmed', confirmations: 3 } }), 'confirm')
  assert.equal(decide({ lookup: { status: 'confirmed', confirmations: 2 } }), 'confirm')
})

test('a mined-but-immature tx keeps waiting', () => {
  assert.equal(decide({ lookup: { status: 'confirmed', confirmations: 1 } }), 'wait')
})

test('an authoritative notfound past expiry expires fast', () => {
  assert.equal(decide({ lookup: { status: 'notfound' }, expired: true }), 'expire')
})

test('keeps monitoring while the node has no definitive result', () => {
  for (const status of ['notfound', 'error', 'mempool']) {
    assert.equal(decide({ lookup: { status } }), 'wait', status)
  }
})

test('clears a locally confirmed tx even if the node reports it missing past expiry', () => {
  assert.equal(
    decide({ lookup: { status: 'notfound' }, expired: true, confirmedInDb: true }),
    'clear'
  )
})
