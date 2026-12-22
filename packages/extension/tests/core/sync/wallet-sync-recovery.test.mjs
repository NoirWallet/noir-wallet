import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { ZcashWorkerClient } from '../../../src/core/worker/client.ts'
import { withWalletRecovery } from '../../../src/background/zcash-recovery.ts'
import { getCommittedHistoryProgress } from '../../../src/lib/zcash-history-extension.ts'

const describe = it.describe

const zcashWalletRuntimeSource = readFileSync(
  new URL('../../../src/background/zcash-wallet-runtime.ts', import.meta.url),
  'utf-8'
)
const syncSchedulerSource = readFileSync(
  new URL('../../../src/background/sync-scheduler.ts', import.meta.url),
  'utf-8'
)
const walletCleanupSource = readFileSync(
  new URL('../../../src/background/wallet-cleanup.ts', import.meta.url),
  'utf-8'
)
const offscreenSource = readFileSync(
  new URL('../../../src/offscreen/offscreen.ts', import.meta.url),
  'utf-8'
)

it('targets only a dispatched batch and preserves its committed response on a late abort', async () => {
  const savedChrome = globalThis.chrome
  const readiness = Promise.withResolvers()
  const dispatched = Promise.withResolvers()
  const requests = []
  globalThis.chrome = {
    offscreen: { hasDocument: () => readiness.promise, createDocument() {} },
    runtime: {
      sendMessage(message, respond) {
        requests.push(message)
        if (message.method === 'wallet.prepareSyncBatchWithJournal') dispatched.resolve(respond)
        else respond({ result: true })
      }
    }
  }
  const client = Object.create(ZcashWorkerClient.prototype)
  client.walletId = 'wallet'
  client.environment = 'extension'
  client.ensureInitialized = async () => {}
  const prepare = signal =>
    client.prepareSyncBatchWithJournal(5000, 'mainnet', 'wallet', true, signal)

  try {
    const early = new AbortController()
    const pending = prepare(early.signal)
    await Promise.resolve()
    early.abort()
    readiness.resolve(true)
    assert.equal(await pending, 'interrupted')
    assert.deepEqual(requests, [])

    const late = new AbortController()
    const batch = prepare(late.signal)
    const respond = await dispatched.promise
    try {
      late.abort()
      const [start, interrupt] = requests
      const { walletId, batchId, ownerId, ownerStartedAt } = start.payload
      assert.equal(typeof batchId, 'string')
      assert.equal(interrupt.type, 'KEYRING_WORKER_RPC')
      assert.equal(interrupt.method, 'wallet.interruptSyncBatch')
      assert.deepEqual(interrupt.payload, { walletId, batchId, ownerId, ownerStartedAt })
    } finally {
      respond({ result: { rangeStart: 100, rangeEnd: 5100, journalSize: 32 } })
    }
    assert.deepEqual(await batch, { rangeStart: 100, rangeEnd: 5100, journalSize: 32 })
  } finally {
    globalThis.chrome = savedChrome
  }
})

function syncSessionHarness() {
  const source = ts.createSourceFile('offscreen.ts', offscreenSource, ts.ScriptTarget.Latest, true)
  const names = [
    'assertCurrentSyncOwner',
    'awaitActiveSyncBatch',
    'waitForActiveSyncBatch',
    'waitForActiveSyncSession',
    'waitForActiveSyncOperations',
    'beginSyncSession',
    'endSyncSession',
    'reconcileWalletState'
  ]
  const declarations = source.statements.filter(
    statement => ts.isFunctionDeclaration(statement) && names.includes(statement.name?.text)
  )
  assert.equal(declarations.length, names.length)
  const code = ts.transpileModule(
    declarations.map(declaration => declaration.getText(source)).join('\n'),
    { compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 } }
  ).outputText
  const sessions = new Map()
  const batches = new Map()
  const owners = new Map()
  const started = new Map()
  const aborted = new Set()
  const dirty = new Set()
  const lanes = new Map()
  const dependencies = {
    activeSyncSessionByWallet: sessions,
    activeSyncBatchByWallet: batches,
    syncOwnerByWallet: owners,
    syncSessionStartedAt: started,
    pendingInitByWallet: new Map(),
    pendingInitStartedAt: new Map(),
    PENDING_INIT_STALE_MS: 90_000,
    getWalletLane: walletId => lanes.get(walletId),
    isSyncSessionActive: walletId => sessions.has(walletId),
    isSyncBatchActive: walletId => batches.has(walletId),
    signalSyncAbort: async walletId => aborted.add(walletId),
    markWalletDirty: walletId => dirty.add(walletId),
    bumpWalletGeneration() {},
    offscreenLog() {},
    offscreenWarn() {}
  }
  const functions = new Function(
    ...Object.keys(dependencies),
    `${code}\nreturn { ${names.join(', ')} }`
  )(...Object.values(dependencies))
  return { ...functions, sessions, batches, aborted, dirty, lanes }
}

it('does not admit a new sync session while the wallet is being restored', () => {
  const harness = syncSessionHarness()
  const owner = { ownerId: 'worker', ownerStartedAt: 100 }
  harness.lanes.set('wallet', { state: 'reload' })
  assert.throws(() => harness.beginSyncSession('wallet', owner), /SYNC_BUSY/)
  assert.equal(harness.sessions.has('wallet'), false)

  harness.lanes.delete('wallet')
  harness.beginSyncSession('wallet', owner)
  assert.equal(harness.sessions.has('wallet'), true)
})

it('new service worker waits for journal completion and rejects the old session owner', async () => {
  const harness = syncSessionHarness()
  const oldOwner = { ownerId: 'old-worker', ownerStartedAt: 100 }
  const newOwner = { ownerId: 'new-worker', ownerStartedAt: 200 }
  const newestOwner = { ownerId: 'newest-worker', ownerStartedAt: 300 }
  harness.beginSyncSession('wallet', oldOwner)
  let finishOldJournal
  harness.batches.set(
    'wallet',
    new Promise(resolve => {
      finishOldJournal = resolve
    })
  )

  const recovery = harness.reconcileWalletState('wallet', newOwner)
  await new Promise(resolve => setImmediate(resolve))
  let finishNewJournal
  harness.batches.set(
    'wallet',
    new Promise(resolve => {
      finishNewJournal = resolve
    })
  )
  const newestRecovery = harness.reconcileWalletState('wallet', newestOwner)
  harness.endSyncSession('wallet', oldOwner)
  assert.equal(harness.sessions.has('wallet'), true)
  assert.equal(harness.aborted.has('wallet'), true)
  assert.equal(harness.dirty.has('wallet'), false)
  assert.throws(() => harness.beginSyncSession('wallet', oldOwner), /owner changed/)

  finishOldJournal()
  await recovery
  assert.equal(harness.sessions.has('wallet'), true)
  assert.equal(harness.dirty.has('wallet'), false)

  finishNewJournal()
  await newestRecovery
  assert.equal(harness.sessions.has('wallet'), false)
  assert.equal(harness.dirty.has('wallet'), true)

  harness.beginSyncSession('wallet', newestOwner)
  harness.endSyncSession('wallet', oldOwner)
  assert.equal(harness.sessions.has('wallet'), true)
  harness.endSyncSession('wallet', newestOwner)
  assert.equal(harness.sessions.has('wallet'), false)
})

it('forced reset takes over a fresh orphan session before dispatching exclusive reset', async () => {
  const harness = syncSessionHarness()
  const oldOwner = { ownerId: 'old-worker', ownerStartedAt: 100 }
  harness.beginSyncSession('wallet', oldOwner)
  let finishOldJournal
  harness.batches.set(
    'wallet',
    new Promise(resolve => {
      finishOldJournal = resolve
    })
  )

  const client = Object.create(ZcashWorkerClient.prototype)
  client.walletId = 'wallet'
  client.environment = 'extension'
  client.isInitialized = false
  client.initDedup = { abort() {} }
  client.accountReady = { reset() {} }
  const requests = []
  client.request = async (method, payload) => {
    requests.push(method)
    if (method === 'wallet.reconcile') {
      return harness.reconcileWalletState(
        payload.walletId,
        { ownerId: payload.ownerId, ownerStartedAt: payload.ownerStartedAt },
        payload.force
      )
    }
    if (method === 'wallet.reset') {
      await harness.waitForActiveSyncOperations(payload.walletId)
      return true
    }
    throw new Error(`Unexpected method: ${method}`)
  }

  const reset = client.reset({ force: true, strict: true }).then(
    () => ({ success: true }),
    error => ({ success: false, error })
  )
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(harness.aborted.has('wallet'), true)
    assert.equal(harness.sessions.has('wallet'), true)
    assert.equal(harness.dirty.has('wallet'), false)
    assert.deepEqual(requests, ['wallet.reconcile'])

    finishOldJournal()
    assert.deepEqual(await reset, { success: true })
    assert.equal(harness.sessions.has('wallet'), false)
    assert.equal(harness.dirty.has('wallet'), true)
    assert.deepEqual(requests, ['wallet.reconcile', 'wallet.reset'])
    assert.throws(() => harness.beginSyncSession('wallet', oldOwner), /owner changed/)
  } finally {
    finishOldJournal()
    harness.endSyncSession('wallet', oldOwner)
    await reset
  }
})

describe('Wallet sync recovery', () => {
  it('keeps recovery exclusive to the wallet and network until the active task settles', async () => {
    const failure = new Error('snapshot commit failed')
    let failRecovery
    const pending = new Promise((resolve, reject) => {
      failRecovery = reject
    })
    const recovery = withWalletRecovery('mainnet', 'wallet', () => pending)
    try {
      await assert.rejects(
        withWalletRecovery('mainnet', 'wallet', async () => true),
        /already running/
      )
      assert.equal(await withWalletRecovery('testnet', 'wallet', async () => true), true)
      assert.equal(await withWalletRecovery('mainnet', 'other', async () => true), true)
    } finally {
      failRecovery(failure)
      await assert.rejects(recovery, failure)
    }
    assert.equal(await withWalletRecovery('mainnet', 'wallet', async () => true), true)
  })

  it('resumes from committed coverage and rejects a replacement snapshot that lost progress', () => {
    const job = {
      state: 'running',
      targetDay: '2024-01-01',
      endDay: '2025-01-01',
      startHeight: 100,
      endExclusive: 400,
      nextHeight: 200
    }
    assert.equal(
      getCommittedHistoryProgress(job, 200, [{ startHeight: 200, endExclusive: 500 }]),
      300
    )
    assert.throws(
      () => getCommittedHistoryProgress(job, 400, [{ startHeight: 400, endExclusive: 500 }]),
      /saved history range is no longer available/
    )
  })

  it('automatically resyncs transaction locator conflicts from the earliest birthday', () => {
    assert.ok(
      zcashWalletRuntimeSource.includes("errMsg.includes('Conflicting Tx Locator map entry')")
    )
    assert.ok(zcashWalletRuntimeSource.includes('Math.min(...birthdayHeights)'))
    assert.ok(
      zcashWalletRuntimeSource.includes('automaticResyncAttemptedWalletIds.add(syncWalletId)')
    )
    assert.ok(zcashWalletRuntimeSource.includes('automatic: true'))

    const sessionEnd = zcashWalletRuntimeSource.lastIndexOf('() => core.endSyncSession()')
    const automaticResync = zcashWalletRuntimeSource.lastIndexOf('await this.resyncZcashWallet(')
    assert.ok(sessionEnd >= 0 && automaticResync > sessionEnd)
  })

  it('holds the sync pause until a destructive wallet mutation settles', () => {
    const enqueueStart = walletCleanupSource.indexOf(
      'private enqueue<T>(mutation: () => Promise<T>)'
    )
    const enqueueEnd = walletCleanupSource.indexOf('private getActiveAccount()', enqueueStart)
    const enqueueSource = walletCleanupSource.slice(enqueueStart, enqueueEnd)
    const walletRemovalStart = syncSchedulerSource.indexOf('async prepareWalletRemoval(')
    const metadataRemovalStart = syncSchedulerSource.indexOf(
      'async prepareMetadataOnlyWalletRemoval(',
      walletRemovalStart
    )
    const walletRemovalSource = syncSchedulerSource.slice(walletRemovalStart, metadataRemovalStart)
    const cancellationStart = syncSchedulerSource.indexOf(
      'async cancelWalletRemoval(',
      metadataRemovalStart
    )
    const metadataRemovalSource = syncSchedulerSource.slice(metadataRemovalStart, cancellationStart)
    const accountRemovalStart = syncSchedulerSource.indexOf(
      'async prepareAccountRemoval(',
      cancellationStart
    )
    const accountRemovalEnd = syncSchedulerSource.indexOf('pauseForTx(): void', accountRemovalStart)
    const accountRemovalSource = syncSchedulerSource.slice(accountRemovalStart, accountRemovalEnd)

    assert.ok(enqueueStart >= 0 && enqueueEnd > enqueueStart)
    assert.ok(enqueueSource.includes('syncScheduler.pauseForTx()'))
    assert.ok(enqueueSource.includes('finally'))
    assert.ok(enqueueSource.includes('syncScheduler.resumeAfterTx()'))
    assert.ok(!walletRemovalSource.includes('waitForActiveSyncIdle(15_000)'))
    assert.ok(walletRemovalSource.includes('waitForWalletSyncIdle(walletId, 15_000)'))
    assert.ok(!metadataRemovalSource.includes('waitForActiveSyncIdle'))
    assert.ok(metadataRemovalSource.includes('waitForWalletSyncIdle(walletId, 15_000)'))
    assert.ok(accountRemovalSource.includes('waitForActiveSyncIdle(15_000)'))
    assert.ok(accountRemovalSource.includes('waitForWalletSyncIdle(walletId, 15_000)'))
    assert.ok(
      walletCleanupSource.includes('syncScheduler.prepareMetadataOnlyWalletRemoval(walletId)')
    )
    assert.ok(syncSchedulerSource.includes('async cancelWalletRemoval(walletId: string)'))
    assert.ok(syncSchedulerSource.includes('this.removedWalletIds.delete(walletId)'))
    assert.ok(
      walletCleanupSource.includes('if (!committed) await syncScheduler.cancelWalletRemoval')
    )
  })
})
