import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { WALLET_CONFIG } from '../../../src/config/wallet.ts'
import { withTimeout, waitForDelayOrAbort } from '../../../src/lib/async-utils.ts'
import { createDebugRequestId, logDebugTiming, traceDebugStage } from '../../../src/lib/logger.ts'
import { resolveSyncScan, shouldMarkSyncJobInterrupted } from '../../../src/core/zcash/sync-job.ts'
import { syncJobStore } from '../../../src/infrastructure/persistence/sync-job-store.ts'
import { isAccountNetworkEnabled } from '../../../src/core/wallet/account-network-selection.ts'
import { isRecoverableSyncJournal } from '../../../src/lib/indexed-db-quarantine.ts'

const require = createRequire(import.meta.url)
const typescript = require('typescript')
const { outputText } = typescript.transpileModule(
  readFileSync(
    new URL('../../../src/background/chains/zcash/zcash-wallet-runtime.ts', import.meta.url),
    'utf8'
  ),
  {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022
    }
  }
)

function installJobStorage(context) {
  const original = globalThis.chrome
  const storage = {}
  globalThis.chrome = {
    storage: {
      local: {
        get: async key => ({ [key]: structuredClone(storage[key]) }),
        set: async values => Object.assign(storage, structuredClone(values))
      }
    }
  }
  context.after(() => {
    if (original === undefined) delete globalThis.chrome
    else globalThis.chrome = original
  })
  return storage
}

test('concurrent sync starts preserve both wallet checkpoints', async context => {
  const storage = installJobStorage(context)
  await Promise.all([
    syncJobStore.markRunning('first', 'one', 'mainnet', 500, 100),
    syncJobStore.markRunning('second', 'two', 'mainnet', 500, 200)
  ])
  assert.deepEqual(Object.keys(storage.sync_jobs).sort(), ['mainnet_first', 'mainnet_second'])
})

test('a concurrent checkpoint cannot restore a removed wallet', async context => {
  installJobStorage(context)
  await syncJobStore.markRunning('first', 'one', 'mainnet', 500, 100)
  await syncJobStore.markRunning('second', 'two', 'mainnet', 500, 200)
  await Promise.all([
    syncJobStore.remove('first', 'mainnet'),
    syncJobStore.checkpoint('second', 'mainnet', 300, 1)
  ])
  assert.equal(await syncJobStore.get('first', 'mainnet'), null)
  assert.equal((await syncJobStore.get('second', 'mainnet')).lastPersistedHeight, 300)
})

test('catch-up after a concurrent failure resumes from the latest checkpoint', async context => {
  installJobStorage(context)
  await syncJobStore.markRunning('wallet', 'account', 'mainnet', 500, 100, false)
  await Promise.all([
    syncJobStore.checkpoint('wallet', 'mainnet', 300, 1),
    syncJobStore.markFailed('wallet', 'mainnet'),
    syncJobStore.markCatchUp('wallet', 'mainnet', 'account')
  ])
  const job = await syncJobStore.get('wallet', 'mainnet')
  assert.equal(job.status, 'interrupted')
  assert.equal(job.resumeOnStartup, true)
  assert.equal(job.lastPersistedHeight, 300)
})

test('startup recovery reconciles only its network without losing concurrent progress', async context => {
  installJobStorage(context)
  await syncJobStore.markRunning('wallet', 'account', 'mainnet', 500, 100)
  await syncJobStore.markRunning('removed', 'other', 'mainnet', 500, 100)
  await syncJobStore.markRunning('wallet', 'account', 'testnet', 500, 100)
  const [resumable] = await Promise.all([
    syncJobStore.recover('mainnet', new Set(['wallet'])),
    syncJobStore.checkpoint('wallet', 'testnet', 300, 1)
  ])
  assert.deepEqual(
    resumable.map(job => job.walletId),
    ['wallet']
  )
  assert.equal((await syncJobStore.get('wallet', 'mainnet')).status, 'interrupted')
  assert.equal(await syncJobStore.get('removed', 'mainnet'), null)
  const other = await syncJobStore.get('wallet', 'testnet')
  assert.equal(other.status, 'running')
  assert.equal(other.lastPersistedHeight, 300)
})

function createSync({
  snapshot = false,
  cdn = true,
  pendingJournal = 0,
  failPersistAt = 0,
  chainTip = 3000,
  abortAfterFirstBatch = true,
  abortAtHeight,
  beforeCommit,
  afterCommit,
  nextCommittedRange,
  rewindOnBatch,
  journalReplayError,
  journalScanRanges = [],
  onJournalReplay,
  reloadOnSummaryAfterReplay = false,
  initialJobHeight,
  checkpointReadable = true,
  previouslyQuarantined = false
} = {}) {
  const events = []
  const batchSizes = []
  const progressUpdates = []
  const cancellation = new AbortController()
  const state = {
    snapshot,
    chainTip,
    pendingJournal,
    scannedHeight: 99,
    persistedHeight: snapshot ? 99 : null,
    pendingBalance: false,
    quarantine: previouslyQuarantined
      ? {
          key: 'mainnet_wallet',
          network: 'mainnet',
          walletId: 'wallet',
          snapshotQuarantined: false,
          journalQuarantined: true,
          reasons: ['journal-replay-failed'],
          detectedAt: 1
        }
      : null,
    job:
      initialJobHeight === undefined
        ? null
        : { status: 'completed', lastPersistedHeight: initialJobHeight },
    sync: { isSyncing: false, syncProgress: 0, currentHeight: 0, latestHeight: 0 },
    persistCalls: 0
  }
  const wallet = {
    id: 'wallet',
    accounts: [
      { id: 'account', birthdayHeight: 100, derivationIndex: 0 },
      { id: 'other-account', birthdayHeight: 100, derivationIndex: 1 }
    ]
  }
  const walletState = {
    wallets: [wallet],
    currentWalletId: wallet.id,
    currentAccountId: 'account',
    getWallet: () => wallet,
    getAccount: (_walletId, accountId) => wallet.accounts.find(account => account.id === accountId)
  }
  const jobs = {
    async prepareScan(walletId, network, input) {
      const scan = resolveSyncScan(state.job, input)
      if (scan.interrupt) await this.markInterrupted(walletId, network, scan.lastPersistedHeight)
      return scan
    },
    async markRunning(_walletId, _accountId, _network, _targetHeight, lastPersistedHeight) {
      state.job = { status: 'running', lastPersistedHeight }
    },
    async checkpoint(_walletId, _network, lastPersistedHeight, batchCount) {
      state.job = { ...state.job, lastPersistedHeight, batchCount }
    },
    async upsert(_walletId, _network, patch) {
      state.job = { ...state.job, ...patch }
    },
    async markFailed() {
      state.job = { status: 'failed' }
    },
    async markInterrupted(_walletId, _network, lastPersistedHeight) {
      state.job = { ...state.job, status: 'interrupted', lastPersistedHeight }
    },
    async markCompleted(_walletId, _network, lastPersistedHeight, targetHeight) {
      state.job = { ...state.job, status: 'completed', lastPersistedHeight, targetHeight }
    }
  }
  function persistSnapshot() {
    if (++state.persistCalls === failPersistAt) throw new Error('Storage write failed')
    state.snapshot = true
    state.persistedHeight = state.scannedHeight
  }
  const dependencies = {
    '@/store/wallet-store': { useWalletStore: { getState: () => walletState } },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getWalletSyncState: () => state.sync,
          setWalletSyncStateFor(_network, _walletId, patch) {
            Object.assign(state.sync, patch)
          }
        })
      }
    },
    '@/infrastructure/chains/runtime-network': {
      DEFAULT_NETWORK: 'mainnet',
      getNetworkConfig: () => ({ compactBlockCdn: cdn ? { baseUrl: 'https://cdn.test' } : null })
    },
    '@/lib/indexed-db-quarantine': { isRecoverableSyncJournal },
    '@/infrastructure/zcash/wallet-core': { isRetryableWalletRpcError: () => false },
    '@/lib/sync-abort': { clearSyncAbort: async () => {} },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    '@/lib/logger': {
      createDebugRequestId,
      logDebugTiming,
      traceDebugStage,
      logger: {
        log() {},
        info() {},
        warn() {},
        error() {},
        refreshCache() {},
        getSyncPrefix: () => '[test wallet]'
      }
    },
    '@/lib/indexed-db': {
      async getWalletPersistenceQuarantine() {
        return state.quarantine
      },
      async hasWalletDb() {
        return state.snapshot
      },
      async getJournalManifest() {
        return state.pendingJournal ? { nextSeq: state.pendingJournal, baseSnapshotSeq: 0 } : null
      },
      async loadJournalScanRanges() {
        return journalScanRanges
      },
      async clearJournalEntries() {
        events.push('clear-journal')
        state.pendingJournal = 0
      },
      async quarantineWalletPersistence(input) {
        state.quarantine = {
          ...input,
          snapshotQuarantined: input.snapshot,
          journalQuarantined: input.journal,
          reasons: [input.reason],
          detectedAt: 1
        }
        return state.quarantine
      },
      async finishSyncJournalRecovery(_record, _manifest, mode) {
        if (mode === 'rescan') {
          state.retainedJournal = state.pendingJournal
          state.pendingJournal = 0
        }
        state.quarantine = null
      }
    },
    '@/core/zcash/sync-job': { shouldMarkSyncJobInterrupted },
    '@/infrastructure/persistence/sync-job-store': { syncJobStore: jobs },
    '@/lib/sync-abort': { clearSyncAbort: async () => {} },
    '@/infrastructure/worker/client': {
      getWorkerClient: () => ({
        abortPendingInit() {},
        clearUnhealthy() {},
        async commitSyncCheckpoint() {
          persistSnapshot()
          state.pendingJournal = 0
          return state.persistedHeight
        }
      })
    },
    '@/services/chains/zcash/pending-zcash-tx': { hasPendingZcashTxForWallet: async () => false },
    '@/config/wallet': { WALLET_CONFIG },
    '@/lib/async-utils': { withTimeout, waitForDelayOrAbort },
    '@/lib/errors': { isRpcEndpointError: () => false },
    '../../transactions/transaction-recipient-recovery': { TransactionRecipientRecovery: class {} }
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', '__DEBUG_LOGS__', outputText)(
    specifier => dependencies[specifier] ?? {},
    module,
    module.exports,
    false
  )
  const runtime = new module.exports.BackgroundZcashWalletRuntime()
  const summary = () => ({
    fully_scanned_height: state.scannedHeight,
    chain_tip_height: state.chainTip,
    account_balances: state.pendingBalance ? [[1, { pending_balance: 10 }]] : []
  })
  let activeDerivationIndex = previouslyQuarantined ? null : 0
  const core = {
    hasAccount: () => activeDerivationIndex !== null,
    hasAccountForDerivation: async derivationIndex => activeDerivationIndex === derivationIndex,
    async restoreFromDB(derivationIndex) {
      if (!checkpointReadable) return false
      activeDerivationIndex = derivationIndex
      return true
    },
    async reloadRuntime(
      _key,
      _recreateWorker,
      _resetWallet,
      _endpoint,
      _syncRecovery,
      requireSnapshot
    ) {
      assert.equal(requireSnapshot, true)
      activeDerivationIndex = null
      state.scannedHeight = state.persistedHeight
    },
    async getWalletSummary() {
      if (reloadOnSummaryAfterReplay && events.includes('replay-journal')) {
        state.scannedHeight = state.persistedHeight
      }
      return summary()
    },
    async beginSyncSession() {
      assert.equal(activeDerivationIndex, 0)
      events.push('begin-session')
    },
    async syncSessionSetup() {},
    async endSyncSession() {
      events.push('end-session')
    },
    async prepareSyncBatchWithJournal(batchSize, _network, _walletId, _refresh, signal) {
      events.push('prepare-batch')
      batchSizes.push(batchSize)
      if (batchSizes.length === rewindOnBatch) {
        state.scannedHeight -= 10
        cancellation.abort()
        if (failPersistAt) {
          events.push('mark-dirty')
          return 'checkpoint-failed'
        }
        state.persistedHeight = state.scannedHeight
        state.pendingJournal = 0
        return 'rewound'
      }
      beforeCommit?.(signal)
      if (signal?.aborted) return 'interrupted'
      if (state.scannedHeight >= state.chainTip) return null
      state.pendingJournal += 1
      const rangeStart = state.scannedHeight + 1
      const rangeEnd = Math.min(rangeStart + (batchSize ?? 5000), state.chainTip + 1)
      const committed = nextCommittedRange?.(state, batchSizes.length) ?? { rangeStart, rangeEnd }
      if (!nextCommittedRange) state.scannedHeight = rangeEnd - 1
      if (abortAfterFirstBatch || state.scannedHeight >= (abortAtHeight ?? Infinity)) {
        cancellation.abort()
      }
      afterCommit?.(signal)
      return { ...committed, journalSize: 32 }
    },
    async replayJournalEntries(_network, _walletId, options) {
      if (cancellation.signal.aborted && options?.allowAfterAbort !== true)
        throw new Error('Sync aborted')
      if (journalReplayError && state.pendingJournal && !state.retainedJournal) {
        state.scannedHeight = 101
        throw journalReplayError
      }
      events.push('replay-journal')
      await onJournalReplay?.()
      return state.pendingJournal
    },
    async persistDb() {
      events.push('persist')
      persistSnapshot()
    },
    async markDirty() {
      events.push('mark-dirty')
    }
  }
  runtime.currentWalletId = wallet.id
  runtime.walletCores.set(wallet.id, core)
  runtime.broadcastPortfolioUpdate = () => {}
  runtime.broadcastSyncProgress = patch => progressUpdates.push(patch)
  runtime.readSyncProgressFromWasm = async () => ({
    fullyScanned: state.scannedHeight,
    chainTip: state.chainTip,
    dirty: false,
    summary: summary()
  })
  return {
    runtime,
    state,
    events,
    batchSizes,
    progressUpdates,
    run: options =>
      runtime.syncBlocks(wallet.id, 'account', { signal: cancellation.signal, ...options })
  }
}

test('starts an incremental scan from the saved checkpoint after journal replay fails twice', async () => {
  const { state, run, progressUpdates } = createSync({
    snapshot: true,
    pendingJournal: 2,
    chainTip: 104,
    abortAfterFirstBatch: false,
    journalReplayError: new Error('Invalid sync journal data at sequence 1')
  })
  const result = await run()
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(state.retainedJournal, 2)
  assert.equal(state.persistedHeight, 104)
  assert.equal(state.quarantine, null)
  assert.equal(
    progressUpdates.some(update => update.syncReason === 'wallet_state_error'),
    false
  )
})

test('retries an already quarantined journal before starting a new scan', async () => {
  const { state, run, events } = createSync({
    snapshot: true,
    pendingJournal: 2,
    previouslyQuarantined: true,
    chainTip: 104,
    abortAfterFirstBatch: false
  })
  const result = await run()
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(state.quarantine, null)
  assert.equal(state.retainedJournal, undefined)
  assert.ok(events.indexOf('replay-journal') < events.indexOf('prepare-batch'))
})

test('keeps recovery data and reports a wallet state error when the checkpoint cannot be reopened', async () => {
  const { state, run } = createSync({
    snapshot: true,
    pendingJournal: 2,
    checkpointReadable: false,
    journalReplayError: new Error('Invalid sync journal data at sequence 1')
  })
  const result = await run()
  assert.equal(result.reason, 'wallet_state_error')
  assert.equal(state.persistedHeight, 99)
  assert.equal(state.pendingJournal, 2)
  assert.deepEqual(state.quarantine.reasons, ['journal-replay-failed'])
})

test('cancellation ends the chain-tip polling delay without waiting for the next poll', async () => {
  const { state, run } = createSync({ snapshot: true, chainTip: 99 })
  state.job = { status: 'completed', lastPersistedHeight: 99 }
  Object.assign(state.sync, { currentHeight: 99, latestHeight: 99, syncProgress: 100 })
  const controller = new AbortController()
  const operation = run({ signal: controller.signal, waitForTipAdvance: true })
  const timer = setTimeout(() => controller.abort(), 0)
  try {
    assert.deepEqual(await withTimeout(operation, 1000), { status: 'aborted' })
    assert.equal(state.snapshot, true)
    assert.equal(state.persistCalls, 0)
    assert.equal(state.sync.isSyncing, false)
    assert.equal(state.sync.syncProgress, 100)
    assert.deepEqual(state.job, { status: 'paused', lastPersistedHeight: 99 })
  } finally {
    clearTimeout(timer)
  }
})

test('cancelled initial chain reads leave the snapshot and journal intact without marking failure', async () => {
  const { runtime, state, events, run } = createSync({ snapshot: true, pendingJournal: 2 })
  const controller = new AbortController()
  runtime.readSyncProgressFromWasm = async (_walletId, _core, options) => {
    assert.strictEqual(options.signal, controller.signal)
    controller.abort()
    throw new DOMException('Aborted', 'AbortError')
  }
  assert.deepEqual(await run({ signal: controller.signal }), { status: 'aborted' })
  assert.equal(state.snapshot, true)
  assert.equal(state.pendingJournal, 2)
  assert.equal(state.job, null)
  assert.equal(state.sync.isSyncing, false)
  assert.deepEqual(events, [])
})

test('a one-batch scan reports active sync while it runs', async () => {
  for (const initialJobHeight of [99, 150, undefined]) {
    const { run, progressUpdates, state } = createSync({
      snapshot: true,
      initialJobHeight,
      chainTip: 300
    })
    await run({ priority: 'background' })
    const activeProgress = progressUpdates.find(
      update => update.isSyncing && update.currentHeight === 99
    )
    assert.ok(activeProgress)
    assert.equal(activeProgress.lastPersistedHeight, initialJobHeight === 99 ? 99 : null)
    assert.equal(progressUpdates.at(-1).lastPersistedHeight, state.persistedHeight)
  }
})

test('a routine background scan completes silently with a pending balance', async () => {
  const { run, state, progressUpdates } = createSync({
    snapshot: true,
    chainTip: 104,
    abortAfterFirstBatch: false
  })
  state.pendingBalance = true
  const result = await run({ priority: 'background', routine: true })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(state.job.status, 'completed')
  assert.equal(progressUpdates.at(-1).syncProgress, 100)
  assert.equal(state.persistedHeight, 104)
  assert.equal(progressUpdates.at(-1).lastPersistedHeight, 104)
  assert.equal(progressUpdates[0].syncProgress, 100)
  assert.equal(
    progressUpdates.some(update => update.isSyncing === true),
    false
  )
})

test('a budgeted routine catch-up persists its checkpoint and resumes from the same progress base', async () => {
  const { run, state, batchSizes, progressUpdates } = createSync({
    snapshot: true,
    chainTip: 199,
    abortAfterFirstBatch: false
  })
  const originalNow = performance.now
  let elapsed = 0
  let clockReads = 0
  Object.defineProperty(performance, 'now', {
    configurable: true,
    value: () => {
      if (batchSizes.length > 0 && !elapsed && ++clockReads >= 2) elapsed = 101
      return originalNow.call(performance) + elapsed
    }
  })
  const routine = { priority: 'background', routine: true }
  try {
    assert.deepEqual(await run({ ...routine, maxDurationMs: 100 }), {
      status: 'partial',
      reason: undefined
    })
  } finally {
    delete performance.now
  }
  assert.deepEqual(batchSizes, [50])
  assert.equal(state.persistedHeight, 149)
  assert.equal(state.pendingJournal, 0)
  assert.equal(state.job.resumeOnStartup, false)
  const progress = state.sync.syncProgress
  assert.equal(progress, 50)
  const updateCount = progressUpdates.length

  assert.equal((await run(routine)).status, 'completed')
  assert.deepEqual(batchSizes, [50, 50])
  assert.equal(state.persistedHeight, 199)
  assert.ok(progressUpdates.slice(updateCount).every(update => update.syncProgress >= progress))
  assert.equal(state.sync.progressBaseHeight, 99)
  assert.equal(state.sync.syncProgress, 100)
})

for (const { gap, expected, routine = false, snapshot = true, cdn = true } of [
  { gap: 50, expected: [50], routine: true },
  { gap: 51, expected: [50, 1] },
  { gap: 101, expected: [51, 50], routine: true },
  { gap: 4999, expected: [...Array(9).fill(500), 499], snapshot: false },
  { gap: 5000, expected: Array(10).fill(500) },
  { gap: 50000, expected: Array(10).fill(5000), routine: true },
  { gap: 50001, expected: [...Array(9).fill(5000), 2501, 2500], cdn: false }
]) {
  test(`scans a backlog of ${gap} blocks in bounded batches`, async () => {
    const chainTip = 99 + gap
    const { run, state, batchSizes, progressUpdates } = createSync({
      snapshot,
      cdn,
      chainTip,
      abortAfterFirstBatch: false
    })

    const result = await run(
      routine ? { priority: 'background', routine } : { priority: 'foreground' }
    )
    assert.equal(result.status, 'completed')
    assert.deepEqual(batchSizes.slice(0, expected.length), expected)
    assert.equal(state.persistedHeight, chainTip)
    assert.ok(progressUpdates.slice(0, -1).every(update => update.syncProgress < 100))
    assert.ok(progressUpdates.some(update => update.isSyncing && update.syncProgress === 99))
    assert.ok(
      progressUpdates.every(update => update.currentHeight >= chainTip || update.syncProgress <= 98)
    )
    if (gap > 50) {
      assert.ok(
        progressUpdates.some(
          update => update.isSyncing && update.syncProgress > 0 && update.syncProgress < 99
        )
      )
    }
    assert.equal(progressUpdates.at(-1).syncProgress, 100)
  })
}

test('commits the actual CDN range and switches to bounded batches near the tip', async () => {
  const { run, state, batchSizes } = createSync({
    chainTip: 10099,
    abortAfterFirstBatch: false,
    nextCommittedRange(state, batch) {
      const rangeStart = state.scannedHeight + 1
      state.scannedHeight += batch === 1 ? 8000 : 1000
      return { rangeStart, rangeEnd: state.scannedHeight + 1 }
    }
  })

  assert.equal((await run({ priority: 'foreground' })).status, 'completed')
  assert.deepEqual(batchSizes.slice(0, 3), [undefined, 1000, 1000])
  assert.equal(state.persistedHeight, state.chainTip)
})

test('a routine scan resizes its tail when the chain tip advances', async () => {
  let state
  let commits = 0
  const fixture = createSync({
    snapshot: true,
    chainTip: 199,
    abortAfterFirstBatch: false,
    afterCommit() {
      if (++commits === 1) state.chainTip = 200
    }
  })
  state = fixture.state

  assert.equal((await fixture.run({ priority: 'background', routine: true })).status, 'completed')
  assert.deepEqual(fixture.batchSizes.slice(0, 3), [50, 50, 1])
  assert.ok(
    fixture.progressUpdates.some(
      update => update.currentHeight === 199 && update.syncProgress === 98
    )
  )
  assert.equal(state.persistedHeight, 200)
})

test('keeps journaled progress when a batch loses its summary and the next request fails', async () => {
  let attempts = 0
  const { run, runtime, state } = createSync({
    snapshot: true,
    chainTip: 299,
    abortAfterFirstBatch: false,
    beforeCommit() {
      if (++attempts === 3) throw new Error('Network unreachable')
    }
  })
  const readProgress = runtime.readSyncProgressFromWasm
  runtime.readSyncProgressFromWasm = async () =>
    attempts === 2
      ? { fullyScanned: 0, chainTip: 299, dirty: false, summary: null }
      : readProgress()

  assert.equal((await run({ priority: 'background', routine: true })).reason, 'network_error')
  assert.equal(state.sync.currentHeight, 149)
  assert.equal(state.sync.syncProgress, 50)
})

test('counts out-of-order journal ranges once without claiming a contiguous scan', async () => {
  const { run, progressUpdates } = createSync({
    snapshot: true,
    chainTip: 299,
    abortAfterFirstBatch: false,
    nextCommittedRange(state, batch) {
      if (batch <= 3) return { rangeStart: 149 + batch * 25, rangeEnd: 199 + batch * 25 }
      if (batch === 4) return { rangeStart: 249, rangeEnd: 300 }
      if (batch === 5) {
        state.scannedHeight = 149
        return { rangeStart: 100, rangeEnd: 150 }
      }
      state.scannedHeight = 299
      return { rangeStart: 150, rangeEnd: 175 }
    }
  })

  assert.equal((await run({ priority: 'foreground' })).status, 'completed')
  const progress = [...new Set(progressUpdates.map(update => update.syncProgress))]
  assert.deepEqual(progress, [0, 25, 38, 50, 63, 88, 99, 100])
  assert.ok(
    progressUpdates.every(update => update.currentHeight === 299 || update.syncProgress < 99)
  )
})

test('shows durable scan progress while a restarted wallet is still replaying its journal', async () => {
  const replayStarted = Promise.withResolvers()
  const finishReplay = Promise.withResolvers()
  const { run, state, progressUpdates } = createSync({
    snapshot: true,
    pendingJournal: 2,
    chainTip: 299,
    abortAfterFirstBatch: false,
    journalScanRanges: [
      { start: 225, end: 260 },
      { start: 250, end: 275 }
    ],
    async onJournalReplay() {
      replayStarted.resolve()
      await finishReplay.promise
    }
  })

  const operation = run({ priority: 'foreground' })
  try {
    await withTimeout(replayStarted.promise, 1000)
    assert.equal(state.sync.isSyncing, true)
    assert.equal(state.sync.syncProgress, 25)
    assert.equal(state.sync.currentHeight, 99)
  } finally {
    finishReplay.resolve()
  }
  assert.equal((await operation).status, 'completed')
  assert.ok(progressUpdates.every(update => update.syncProgress >= 25))
  assert.equal(state.sync.syncProgress, 100)
})

test('retains the checkpoint and progress if the summary is missing when resuming', async () => {
  const { run, runtime, state, batchSizes } = createSync({ snapshot: true, chainTip: 299 })
  Object.assign(state.sync, {
    currentHeight: 99,
    latestHeight: 299,
    lastPersistedHeight: 99,
    progressBaseHeight: 49,
    syncProgress: 20
  })
  runtime.readSyncProgressFromWasm = async () => ({
    fullyScanned: 0,
    chainTip: 299,
    dirty: false,
    summary: null
  })

  assert.deepEqual(await run(), { status: 'partial', reason: 'sync_stall' })
  assert.equal(state.sync.syncProgress, 20)
  assert.equal(state.sync.lastPersistedHeight, 99)
  assert.deepEqual(batchSizes, [])
})

test('routine catch-up keeps the journal when a user action interrupts its batch', async () => {
  const { run, state, batchSizes } = createSync({ snapshot: true })
  assert.equal((await run({ priority: 'background', routine: true })).status, 'partial')
  assert.deepEqual(batchSizes, [291])
  assert.equal(state.persistedHeight, 99)
  assert.equal(state.pendingJournal, 1)
  assert.equal(state.job.resumeOnStartup, false)
})

for (const { label, chainTip, previousProgress, silentProgress } of [
  {
    label: 'retains visible backlog progress',
    chainTip: 104,
    previousProgress: 99,
    silentProgress: 99
  },
  { label: 'ignores stale zero progress', chainTip: 100, previousProgress: 0, silentProgress: 100 }
]) {
  test(`a silent near-tip batch ${label} until the scan completes`, async () => {
    const { run, state, progressUpdates } = createSync({
      snapshot: true,
      chainTip,
      abortAfterFirstBatch: false
    })
    Object.assign(state.sync, {
      syncProgress: previousProgress,
      currentHeight: 99,
      latestHeight: chainTip
    })

    assert.equal((await run({ priority: 'background' })).status, 'completed')
    assert.equal(progressUpdates[0].isSyncing, false)
    assert.equal(progressUpdates[0].syncProgress, silentProgress)
    assert.equal(progressUpdates.at(-1).currentHeight, chainTip)
    assert.equal(progressUpdates.at(-1).syncProgress, 100)
  })
}

test('cancels an in-flight historical batch without advancing the durable checkpoint', async () => {
  const controller = new AbortController()
  const { state, events, batchSizes, run } = createSync({
    snapshot: true,
    chainTip: 50099,
    beforeCommit(signal) {
      assert.equal(signal, controller.signal)
      controller.abort()
    }
  })

  assert.deepEqual(await run({ signal: controller.signal }), { status: 'aborted' })
  assert.deepEqual(batchSizes, [undefined])
  assert.equal(state.persistedHeight, 99)
  assert.equal(state.scannedHeight, 99)
  assert.equal(state.pendingJournal, 0)
  assert.equal(state.job.batchCount, 0)
  assert.equal(state.job.status, 'paused')
  assert.equal(events.includes('mark-dirty'), false)
})

test('retains a completed batch when cancellation races a reload before snapshotting', async () => {
  const controller = new AbortController()
  const { state, events, batchSizes, run } = createSync({
    chainTip: 50099,
    abortAfterFirstBatch: false,
    reloadOnSummaryAfterReplay: true,
    afterCommit: () => controller.abort()
  })
  const result = await run({ signal: controller.signal })

  assert.equal(result.status, 'partial')
  assert.deepEqual(batchSizes, [undefined])
  assert.equal(state.persistedHeight, 5099)
  assert.equal(state.pendingJournal, 0)
  assert.equal(state.job.batchCount, 1)
  assert.equal(state.quarantine, null)
  assert.equal(state.job.status, 'paused')
  assert.equal(state.sync.isSyncing, false)
  assert.equal(state.sync.syncProgress, 10)
  assert.equal(state.sync.currentHeight, state.persistedHeight)
  assert.equal(state.sync.latestHeight, 50099)
  assert.equal(state.sync.etaMs, null)
  assert.equal(events.includes('mark-dirty'), false)
})

test('an interrupted rewind cannot replay an obsolete journal over the rewound database', async () => {
  for (const failPersistAt of [0, 1]) {
    const { state, events, run } = createSync({
      snapshot: true,
      initialJobHeight: 99,
      chainTip: 50099,
      abortAfterFirstBatch: false,
      rewindOnBatch: 2,
      failPersistAt
    })
    assert.deepEqual(await run(), { status: 'aborted' })
    assert.equal(events.includes('replay-journal'), false)
    assert.equal(state.pendingJournal, failPersistAt ? 1 : 0)
    assert.equal(state.persistedHeight, failPersistAt ? 99 : 5089)
    assert.equal(state.job.lastPersistedHeight, state.persistedHeight)
    assert.equal(state.sync.lastPersistedHeight, state.persistedHeight)
    assert.equal(state.job.status, failPersistAt ? 'interrupted' : 'paused')
  }
})

test('does not scan or discard recovery data if the initial snapshot cannot be saved', async () => {
  const { state, events, run } = createSync({ failPersistAt: 1 })
  const result = await run()

  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'wallet_state_error')
  assert.equal(events.includes('begin-session'), false)
  assert.equal(events.includes('prepare-batch'), false)
  assert.equal(events.includes('clear-journal'), false)
  assert.equal(state.snapshot, false)
  assert.equal(state.quarantine, null)
})

test('preserves the base snapshot and journal if the interrupted checkpoint write fails', async () => {
  const { state, events, run } = createSync({
    snapshot: true,
    initialJobHeight: 99,
    failPersistAt: 1
  })
  const result = await run()

  assert.equal(result.status, 'partial')
  assert.equal(state.persistedHeight, 99)
  assert.equal(state.pendingJournal, 1)
  assert.equal(state.sync.currentHeight, state.persistedHeight)
  assert.equal(state.sync.lastPersistedHeight, state.persistedHeight)
  assert.equal(state.snapshot, true)
  assert.equal(events.includes('mark-dirty'), true)
  assert.equal(state.job.status, 'interrupted')
  assert.equal(state.job.lastPersistedHeight, state.persistedHeight)
  assert.equal(state.quarantine, null)
})

test('resumes from the latest periodic snapshot if saving on pause fails', async () => {
  const { state, run } = createSync({
    snapshot: true,
    failPersistAt: 2,
    chainTip: 70099,
    abortAfterFirstBatch: false,
    abortAtHeight: 55099
  })

  assert.equal((await run({ priority: 'background' })).status, 'partial')
  assert.equal(state.persistedHeight, 50099)
  assert.equal(state.pendingJournal, 1)
  assert.equal(state.job.status, 'interrupted')
  assert.equal(state.job.lastPersistedHeight, state.persistedHeight)
  assert.equal(state.sync.currentHeight, state.persistedHeight)
  assert.equal(state.sync.lastPersistedHeight, state.persistedHeight)
})

test('does not manufacture a base snapshot for an existing unanchored journal', async () => {
  const { state, events, run } = createSync({ pendingJournal: 3 })
  const result = await run()

  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'wallet_state_error')
  assert.equal(state.quarantine.reason, 'journal-without-snapshot')
  assert.equal(state.pendingJournal, 3)
  assert.equal(state.snapshot, false)
  assert.deepEqual(events, [])
})

test('settles the completed target before publishing 100% and leaves new blocks for the next sync', async () => {
  const { state, runtime, events, progressUpdates, run } = createSync({
    snapshot: true,
    chainTip: 199,
    abortAfterFirstBatch: false
  })
  const readProgress = runtime.readSyncProgressFromWasm
  const tipsUsedForCompletion = []
  runtime.readSyncProgressFromWasm = async (...args) => {
    if (args[2]?.forSyncDecision) tipsUsedForCompletion.push(args[2]?.knownTip)
    if (events.includes('end-session')) state.chainTip = 201
    return readProgress(...args)
  }
  let finishRefresh
  const refresh = new Promise(resolve => {
    finishRefresh = resolve
  })
  let startRefresh
  const refreshing = new Promise(resolve => {
    startRefresh = resolve
  })
  const scan = run({
    async refreshBalancesBeforeCompletion() {
      startRefresh()
      await refresh
    }
  })

  await Promise.race([refreshing, scan])
  try {
    assert.equal(state.persistedHeight, 199)
    assert.equal(state.sync.syncProgress, 99)
    assert.equal(state.sync.latestHeight, 201)
    assert.equal(state.sync.isSyncing, true)
    assert.deepEqual(tipsUsedForCompletion.slice(-2), [199, 199])
  } finally {
    finishRefresh()
  }
  assert.equal((await scan).status, 'completed')
  assert.equal(state.sync.syncProgress, 100)
  assert.equal(state.sync.isSyncing, false)
  assert.equal(state.sync.currentHeight, 199)
  assert.equal(state.sync.latestHeight, 201)
  assert.equal(state.job.targetHeight, 199)
  assert.ok(progressUpdates.slice(0, -1).every(update => update.syncProgress < 100))

  assert.equal((await run({ priority: 'background', routine: true })).status, 'completed')
  assert.equal(state.persistedHeight, 201)
})
