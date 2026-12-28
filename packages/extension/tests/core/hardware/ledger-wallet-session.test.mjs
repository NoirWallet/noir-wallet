import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  applyLedgerWalletSession,
  cancelLedgerWalletSession,
  completeLedgerWalletWork,
  completeRemoteLedgerWalletWork,
  enqueueCoordinatorLedgerWork,
  failLedgerWalletHostMount,
  getLedgerWalletSession,
  initialLedgerWalletSession,
  ledgerClusterSigningLocked,
  markLedgerWalletHostMounted,
  reduceLedgerWalletSession,
  rememberLedgerInlineRequest,
  takeLedgerInlineRequests,
  unmarkLedgerWalletHostMounted,
  waitForLedgerWalletHost,
  withLedgerWalletSession
} from '../../../src/popup/services/ledger-wallet-session.ts'

function append(session, id, title = 'Sign transfer', network = 'Ethereum') {
  return reduceLedgerWalletSession(session, { type: 'append', id, title, network })
}

function appendCluster(session, id, sequence, total) {
  return reduceLedgerWalletSession(session, {
    type: 'append',
    id,
    title: `Transfer ${sequence} of ${total}`,
    network: 'NEAR',
    clusterTransfer: { sequence, total }
  })
}

function confirmStep(session, id) {
  const signing = reduceLedgerWalletSession(session, { type: 'signing', id })
  return reduceLedgerWalletSession(signing, { type: 'confirmed', id })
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

it('keeps Cluster progress on an appended drawer step', () => {
  const session = appendCluster(initialLedgerWalletSession(), 'cluster-1', 1, 3)
  assert.deepEqual(session.steps[0].clusterTransfer, { sequence: 1, total: 3 })
})

it('leaves Cluster signing unlocked after 2/3 while the next transfer is not appended', () => {
  let session = appendCluster(initialLedgerWalletSession(), 'cluster-1', 1, 3)
  session = confirmStep(session, 'cluster-1')
  session = appendCluster(session, 'cluster-2', 2, 3)
  session = confirmStep(session, 'cluster-2')
  assert.equal(session.steps.at(-1).status, 'confirmed')
  assert.equal(ledgerClusterSigningLocked(session), false)
})

it('locks Cluster signing after 3/3 is confirmed and no step is in flight or failed', () => {
  let session = appendCluster(initialLedgerWalletSession(), 'cluster-1', 1, 3)
  session = confirmStep(session, 'cluster-1')
  session = appendCluster(session, 'cluster-2', 2, 3)
  session = confirmStep(session, 'cluster-2')
  session = appendCluster(session, 'cluster-3', 3, 3)
  session = confirmStep(session, 'cluster-3')
  assert.equal(ledgerClusterSigningLocked(session), true)
})

it('leaves Cluster signing unlocked after 3/3 fails', () => {
  let session = appendCluster(initialLedgerWalletSession(), 'cluster-1', 1, 3)
  session = confirmStep(session, 'cluster-1')
  session = appendCluster(session, 'cluster-2', 2, 3)
  session = confirmStep(session, 'cluster-2')
  session = appendCluster(session, 'cluster-3', 3, 3)
  session = reduceLedgerWalletSession(session, { type: 'signing', id: 'cluster-3' })
  session = reduceLedgerWalletSession(session, { type: 'failed', id: 'cluster-3' })
  assert.equal(session.steps.at(-1).status, 'failed')
  assert.equal(ledgerClusterSigningLocked(session), false)
})

it('leaves non-Cluster signing unlocked after every step is confirmed', () => {
  let session = append(initialLedgerWalletSession(), 'step-1')
  session = confirmStep(session, 'step-1')
  session = append(session, 'step-2', 'Swap', 'Ethereum')
  session = confirmStep(session, 'step-2')
  assert.equal(ledgerClusterSigningLocked(session), false)
})

it('locks Cluster signing after the last coordinator request is confirmed', async () => {
  markLedgerWalletHostMounted()
  try {
    await withLedgerWalletSession(async () => {
      for (const sequence of [1, 2, 3]) {
        const requestId = `cluster-${sequence}`
        const pending = enqueueCoordinatorLedgerWork({
          requestId,
          title: `Transfer ${sequence}/3`,
          network: 'Base',
          clusterTransfer: {
            sequence,
            total: 3,
            amountRaw: '1000',
            decimals: 6,
            symbol: 'USDC'
          }
        })
        applyLedgerWalletSession({ type: 'signing', id: requestId })
        applyLedgerWalletSession({ type: 'confirmed', id: requestId })
        completeLedgerWalletWork(requestId)
        await pending
        assert.deepEqual(getLedgerWalletSession().steps[sequence - 1].clusterTransfer, {
          sequence,
          total: 3
        })
        assert.equal(ledgerClusterSigningLocked(getLedgerWalletSession()), sequence === 3)
      }
    })
  } finally {
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
  }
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
