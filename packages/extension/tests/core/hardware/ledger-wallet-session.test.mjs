import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  applyLedgerWalletSession,
  cancelLedgerWalletSession,
  completeLedgerWalletWork,
  completeRemoteLedgerWalletWork,
  enqueueCoordinatorLedgerWork,
  failLedgerWalletHostMount,
  failLedgerWalletWork,
  getLedgerWalletSession,
  initialLedgerWalletSession,
  ledgerClusterSigningLocked,
  markLedgerWalletHostMounted,
  planLedgerWalletSession,
  reduceLedgerWalletSession,
  rememberLedgerInlineRequest,
  signZcashLedgerTransfer,
  subscribeLedgerWalletSession,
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

it('plans every drawer step as waiting and opens the session', () => {
  cancelLedgerWalletSession()
  try {
    planLedgerWalletSession([
      { title: 'Wrap NEAR', network: 'NEAR' },
      { title: 'Token transfer', network: 'NEAR' }
    ])
    const session = getLedgerWalletSession()
    assert.equal(session.open, true)
    assert.deepEqual(
      session.steps.map(step => ({ id: step.id, title: step.title, status: step.status })),
      [
        { id: 'plan:0', title: 'Wrap NEAR', status: 'waiting' },
        { id: 'plan:1', title: 'Token transfer', status: 'waiting' }
      ]
    )
  } finally {
    cancelLedgerWalletSession()
  }
})

it('binds the first request to the first planned step instead of appending', async () => {
  cancelLedgerWalletSession()
  try {
    planLedgerWalletSession([
      { title: 'Wrap NEAR', network: 'NEAR' },
      { title: 'Token transfer', network: 'NEAR' }
    ])
    const pending = enqueueCoordinatorLedgerWork({
      requestId: 'req-wrap',
      title: 'Wrap NEAR',
      network: 'NEAR'
    })
    const session = getLedgerWalletSession()
    assert.equal(session.steps.length, 2)
    assert.equal(session.steps[0].id, 'req-wrap')
    assert.equal(session.steps[0].title, 'Wrap NEAR')
    assert.equal(session.steps[1].id, 'plan:1')
    assert.equal(session.steps[1].status, 'waiting')
    applyLedgerWalletSession({ type: 'signing', id: 'req-wrap' })
    applyLedgerWalletSession({ type: 'confirmed', id: 'req-wrap' })
    completeLedgerWalletWork('req-wrap')
    await pending
  } finally {
    cancelLedgerWalletSession()
  }
})

it('keeps the session open after the first planned step confirms while confirm is armed', async () => {
  markLedgerWalletHostMounted()
  try {
    await withLedgerWalletSession(async () => {
      planLedgerWalletSession([
        { title: 'Wrap NEAR', network: 'NEAR' },
        { title: 'Token transfer', network: 'NEAR' }
      ])
      const first = enqueueCoordinatorLedgerWork({
        requestId: 'req-wrap',
        title: 'Wrap NEAR',
        network: 'NEAR'
      })
      applyLedgerWalletSession({ type: 'signing', id: 'req-wrap' })
      applyLedgerWalletSession({ type: 'confirmed', id: 'req-wrap' })
      completeLedgerWalletWork('req-wrap')
      await first
      const session = getLedgerWalletSession()
      assert.equal(session.open, true)
      assert.equal(session.steps[0].status, 'confirmed')
      assert.equal(session.steps[1].id, 'plan:1')
      assert.equal(session.steps[1].status, 'waiting')
      const second = enqueueCoordinatorLedgerWork({
        requestId: 'req-transfer',
        title: 'Token transfer',
        network: 'NEAR'
      })
      applyLedgerWalletSession({ type: 'signing', id: 'req-transfer' })
      applyLedgerWalletSession({ type: 'confirmed', id: 'req-transfer' })
      completeLedgerWalletWork('req-transfer')
      await second
    })
    assert.deepEqual(getLedgerWalletSession(), initialLedgerWalletSession())
  } finally {
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
  }
})

it('closes a planned session when confirm fails before the first request', async () => {
  markLedgerWalletHostMounted()
  try {
    await assert.rejects(
      withLedgerWalletSession(async () => {
        planLedgerWalletSession([
          { title: 'Wrap NEAR', network: 'NEAR' },
          { title: 'Token transfer', network: 'NEAR' }
        ])
        throw new Error('confirm failed')
      }),
      /confirm failed/
    )
    assert.deepEqual(getLedgerWalletSession(), initialLedgerWalletSession())
  } finally {
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
  }
})

it('does not bind the next request onto a retried step that already had a request id', async () => {
  markLedgerWalletHostMounted()
  try {
    await withLedgerWalletSession(async () => {
      const first = enqueueCoordinatorLedgerWork({
        requestId: 'req-1',
        title: 'Authorize',
        network: 'NEAR'
      })
      applyLedgerWalletSession({ type: 'signing', id: 'req-1' })
      applyLedgerWalletSession({ type: 'failed', id: 'req-1' })
      failLedgerWalletWork('req-1', new Error('device failed'))
      await assert.rejects(first, /device failed/)
      applyLedgerWalletSession({ type: 'retry', id: 'req-1' })
      const second = enqueueCoordinatorLedgerWork({
        requestId: 'req-2',
        title: 'Token transfer',
        network: 'NEAR'
      })
      const session = getLedgerWalletSession()
      assert.deepEqual(
        session.steps.map(step => ({ id: step.id, title: step.title, status: step.status })),
        [
          { id: 'req-1', title: 'Authorize', status: 'waiting' },
          { id: 'req-2', title: 'Token transfer', status: 'waiting' }
        ]
      )
      cancelLedgerWalletSession()
      await assert.rejects(second, /cancelled/)
    })
  } finally {
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
  }
})

it('clears unbound planned steps when the session is cancelled', async () => {
  cancelLedgerWalletSession()
  try {
    planLedgerWalletSession([
      { title: 'Wrap NEAR', network: 'NEAR' },
      { title: 'Token transfer', network: 'NEAR' }
    ])
    const pending = enqueueCoordinatorLedgerWork({
      requestId: 'req-wrap',
      title: 'Wrap NEAR',
      network: 'NEAR'
    })
    cancelLedgerWalletSession()
    await assert.rejects(pending, /cancelled/)
    assert.deepEqual(getLedgerWalletSession(), initialLedgerWalletSession())
  } finally {
    cancelLedgerWalletSession()
  }
})

it('fills later Cluster Transfer placeholders from the first request', async () => {
  cancelLedgerWalletSession()
  try {
    const pending = enqueueCoordinatorLedgerWork({
      requestId: 'cluster-1',
      title: 'Transfer 1/3 · 1 USDC',
      network: 'NEAR',
      clusterTransfer: { sequence: 1, total: 3 }
    })
    const session = getLedgerWalletSession()
    assert.equal(session.steps.length, 3)
    assert.equal(session.steps[0].id, 'cluster-1')
    assert.deepEqual(
      session.steps.slice(1).map(step => ({
        id: step.id,
        title: step.title,
        status: step.status,
        clusterTransfer: step.clusterTransfer
      })),
      [
        {
          id: 'cluster-plan:2',
          title: 'Transfer 2/3',
          status: 'waiting',
          clusterTransfer: { sequence: 2, total: 3 }
        },
        {
          id: 'cluster-plan:3',
          title: 'Transfer 3/3',
          status: 'waiting',
          clusterTransfer: { sequence: 3, total: 3 }
        }
      ]
    )
    applyLedgerWalletSession({ type: 'signing', id: 'cluster-1' })
    applyLedgerWalletSession({ type: 'confirmed', id: 'cluster-1' })
    completeLedgerWalletWork('cluster-1')
    await pending
  } finally {
    cancelLedgerWalletSession()
  }
})

function installChromeSessionStorage() {
  const originalChrome = globalThis.chrome
  const storage = new Map()
  globalThis.chrome = {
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
          for (const key of Array.isArray(keys) ? keys : [keys]) storage.delete(key)
        }
      }
    }
  }
  return () => {
    if (originalChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = originalChrome
  }
}

function waitForLedgerSession(predicate) {
  if (predicate(getLedgerWalletSession())) return Promise.resolve()
  return new Promise(resolve => {
    const unsubscribe = subscribeLedgerWalletSession(() => {
      if (!predicate(getLedgerWalletSession())) return
      unsubscribe()
      resolve()
    })
  })
}

async function enqueueWaitingShieldStep() {
  const pending = signZcashLedgerTransfer({
    request: {
      kind: 'shield',
      walletId: 'wallet-1',
      accountId: 'account-1',
      amount: '1'
    },
    title: 'Shield',
    network: 'Zcash'
  })
  await waitForLedgerSession(session => session.steps.length === 1)
  return { pending, id: getLedgerWalletSession().steps[0].id }
}

it('inserts coordinator Authorize before a waiting Zcash Shield step', async () => {
  const restoreChrome = installChromeSessionStorage()
  markLedgerWalletHostMounted()
  try {
    const shield = await enqueueWaitingShieldStep()
    const authorizePending = enqueueCoordinatorLedgerWork({
      requestId: 'req-authorize',
      title: 'Authorize',
      network: 'NEAR'
    })
    try {
      assert.deepEqual(
        getLedgerWalletSession().steps.map(step => ({ id: step.id, title: step.title })),
        [
          { id: 'req-authorize', title: 'Authorize' },
          { id: shield.id, title: 'Shield' }
        ]
      )
    } finally {
      cancelLedgerWalletSession()
      await assert.rejects(shield.pending, /cancelled/)
      await assert.rejects(authorizePending, /cancelled/)
    }
  } finally {
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
    restoreChrome()
  }
})

it('appends coordinator Authorize after Zcash Shield is already signing', async () => {
  const restoreChrome = installChromeSessionStorage()
  markLedgerWalletHostMounted()
  try {
    const shield = await enqueueWaitingShieldStep()
    applyLedgerWalletSession({ type: 'signing', id: shield.id })
    const authorizePending = enqueueCoordinatorLedgerWork({
      requestId: 'req-authorize',
      title: 'Authorize',
      network: 'NEAR'
    })
    try {
      assert.deepEqual(
        getLedgerWalletSession().steps.map(step => ({ id: step.id, title: step.title })),
        [
          { id: shield.id, title: 'Shield' },
          { id: 'req-authorize', title: 'Authorize' }
        ]
      )
    } finally {
      cancelLedgerWalletSession()
      await assert.rejects(shield.pending, /cancelled/)
      await assert.rejects(authorizePending, /cancelled/)
    }
  } finally {
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
    restoreChrome()
  }
})

it('keeps Cluster signing unlocked until the last planned Cluster step is confirmed', async () => {
  markLedgerWalletHostMounted()
  try {
    await withLedgerWalletSession(async () => {
      for (const sequence of [1, 2, 3]) {
        const requestId = `cluster-${sequence}`
        const pending = enqueueCoordinatorLedgerWork({
          requestId,
          title: `Transfer ${sequence}/3`,
          network: 'NEAR',
          clusterTransfer: { sequence, total: 3 }
        })
        assert.equal(getLedgerWalletSession().steps.length, 3)
        assert.equal(ledgerClusterSigningLocked(getLedgerWalletSession()), false)
        applyLedgerWalletSession({ type: 'signing', id: requestId })
        applyLedgerWalletSession({ type: 'confirmed', id: requestId })
        completeLedgerWalletWork(requestId)
        await pending
        assert.equal(ledgerClusterSigningLocked(getLedgerWalletSession()), sequence === 3)
      }
    })
  } finally {
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
  }
})
