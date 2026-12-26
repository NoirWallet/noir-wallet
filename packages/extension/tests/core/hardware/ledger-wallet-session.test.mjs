import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  cancelLedgerWalletSession,
  completeRemoteLedgerWalletWork,
  enqueueCoordinatorLedgerWork,
  failLedgerWalletHostMount,
  getLedgerWalletSession,
  initialLedgerWalletSession,
  markLedgerWalletHostMounted,
  reduceLedgerWalletSession,
  rememberLedgerInlineRequest,
  takeLedgerInlineRequests,
  unmarkLedgerWalletHostMounted,
  waitForLedgerWalletHost,
  withLedgerWalletSession
} from '../../../src/services/hardware/ledger-wallet-session.ts'

function append(session, id, title = 'Sign transfer', network = 'Ethereum') {
  return reduceLedgerWalletSession(session, { type: 'append', id, title, network })
}

it('opens the session when the first step is appended', () => {
  const session = append(initialLedgerWalletSession(), 'step-1')
  assert.equal(session.open, true)
  assert.equal(session.steps.length, 1)
  assert.equal(session.steps[0].id, 'step-1')
  assert.equal(session.steps[0].status, 'waiting')
  assert.equal(session.activeId, null)
})

it('appends a second request onto the same open session', () => {
  const first = append(initialLedgerWalletSession(), 'step-1', 'Approve', 'Ethereum')
  const second = append(first, 'step-2', 'Swap', 'Ethereum')
  assert.equal(second.open, true)
  assert.deepEqual(
    second.steps.map(step => step.id),
    ['step-1', 'step-2']
  )
  assert.equal(second.steps[1].title, 'Swap')
})

it('queues the next request while the current step is signing', () => {
  let session = append(initialLedgerWalletSession(), 'evm', 'Confirm address', 'Ethereum')
  session = reduceLedgerWalletSession(session, { type: 'signing', id: 'evm' })
  session = append(session, 'near', 'Verify NEAR', 'NEAR')
  assert.equal(session.steps[0].status, 'signing')
  assert.equal(session.steps[1].status, 'waiting')
  assert.equal(session.activeId, 'evm')
  assert.throws(
    () => reduceLedgerWalletSession(session, { type: 'signing', id: 'near' }),
    /another step is active/
  )
})

it('keeps the chain hash on a confirmed step', () => {
  let session = append(initialLedgerWalletSession(), 'step-1')
  session = reduceLedgerWalletSession(session, { type: 'signing', id: 'step-1' })
  session = reduceLedgerWalletSession(session, {
    type: 'confirmed',
    id: 'step-1',
    hash: '0xabc123'
  })
  assert.equal(session.steps[0].status, 'confirmed')
  assert.equal(session.steps[0].hash, '0xabc123')
  assert.equal(session.activeId, null)
  assert.equal(session.open, true)
})

it('rejects a signing wait when the wallet host cannot register', async () => {
  unmarkLedgerWalletHostMounted()
  failLedgerWalletHostMount()
  await assert.rejects(waitForLedgerWalletHost(), /could not start/)
  markLedgerWalletHostMounted()
  await waitForLedgerWalletHost()
  unmarkLedgerWalletHostMounted()
})

it('holds an inline request until the bound host can take it', () => {
  rememberLedgerInlineRequest({
    type: 'LEDGER_INLINE_SIGNING',
    requestId: 'req-1',
    hostDocumentId: 'doc-1'
  })
  assert.deepEqual(takeLedgerInlineRequests(null), [])
  assert.deepEqual(takeLedgerInlineRequests({ kind: 'document', documentId: 'other' }), [])
  assert.deepEqual(takeLedgerInlineRequests({ kind: 'document', documentId: 'doc-1' }), [
    { requestId: 'req-1', hostDocumentId: 'doc-1' }
  ])
})

it('clears the session when it is closed', () => {
  let session = append(initialLedgerWalletSession(), 'step-1')
  session = reduceLedgerWalletSession(session, { type: 'signing', id: 'step-1' })
  session = reduceLedgerWalletSession(session, {
    type: 'confirmed',
    id: 'step-1',
    hash: '0xabc123'
  })
  session = reduceLedgerWalletSession(session, { type: 'close' })
  assert.deepEqual(session, initialLedgerWalletSession())
})

it('returns a failed step to waiting so confirmation can retry', () => {
  let session = append(initialLedgerWalletSession(), 'step-1')
  session = reduceLedgerWalletSession(session, { type: 'signing', id: 'step-1' })
  session = reduceLedgerWalletSession(session, { type: 'failed', id: 'step-1' })
  session = reduceLedgerWalletSession(session, { type: 'retry', id: 'step-1' })
  assert.equal(session.steps[0].status, 'waiting')
  assert.equal(session.activeId, null)
})

it('ignores a failed step after the session is already closed', () => {
  let session = append(initialLedgerWalletSession(), 'step-1')
  session = reduceLedgerWalletSession(session, { type: 'signing', id: 'step-1' })
  session = reduceLedgerWalletSession(session, { type: 'close' })
  session = reduceLedgerWalletSession(session, { type: 'failed', id: 'step-1' })
  assert.deepEqual(session, initialLedgerWalletSession())
})

it('lets wallet confirm finish after a remote Ledger signature settles a waiting step', async () => {
  markLedgerWalletHostMounted()
  try {
    const result = await withLedgerWalletSession(async () => {
      const pending = enqueueCoordinatorLedgerWork({
        requestId: 'req-remote',
        title: 'Authorize',
        network: 'NEAR'
      })
      completeRemoteLedgerWalletWork('req-remote')
      await pending
      return 'confirm-returned'
    })
    assert.equal(result, 'confirm-returned')
    assert.deepEqual(getLedgerWalletSession(), initialLedgerWalletSession())
  } finally {
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
  }
})
