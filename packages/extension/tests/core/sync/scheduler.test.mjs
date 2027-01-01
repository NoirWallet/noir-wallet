import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { isAccountNetworkEnabled } from '../../../src/core/wallet/account-network-selection.ts'
import { waitForSharedPromise } from '../../../src/lib/async-utils.ts'
import { bonsaiQueryFailure } from '../../../src/core/zcash/wallet-rpc-errors.ts'
import { ZcashSyncRequiredError } from '../../../src/core/zcash/transfer-result.ts'
import { WALLET_CONFIG } from '../../../src/config/wallet.ts'
import { isRecoverableSyncJournal } from '../../../src/lib/indexed-db-quarantine.ts'

const require = createRequire(import.meta.url)
const typescript = require('typescript')

const { outputText } = typescript.transpileModule(
  readFileSync(new URL('../../../src/background/sync/sync-scheduler.ts', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022
    }
  }
)

function loadScheduler(dependencies) {
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(
    specifier =>
      specifier === '@/lib/async-utils'
        ? { waitForSharedPromise }
        : (dependencies[specifier] ?? {}),
    module,
    module.exports
  )
  return new module.exports.SyncScheduler()
}

function setupChrome(messages = []) {
  globalThis.chrome = {
    alarms: { create: () => {}, clear: () => {} },
    runtime: { sendMessage: async message => messages.push(message) }
  }
}

function createSchedulerHarness({ storedSyncState } = {}) {
  let quarantine = null
  let hasSession = true
  let initializationCount = 0
  const syncStates = []
  const messages = []
  const runtime = {
    getNetwork: () => 'mainnet',
    getWalletScannedHeight: () => 20,
    canRecoverSyncJournal: isRecoverableSyncJournal,
    hasTransactionHistoryRefreshFailure: () => false,
    isWalletSyncing: () => false,
    finishSyncPreflight: () => {},
    initialize: async () => {
      initializationCount++
    },
    isLocked: () => true,
    needsSyncCredential: () => true
  }
  const wallet = { id: 'wallet-a', accounts: [{ id: 'account-a' }] }
  const dependencies = {
    '../chains/zcash/zcash-wallet-runtime': { backgroundZcashWalletRuntime: runtime },
    '@/lib/logger': { logger: { warn: () => {} } },
    '@/lib/indexed-db': {
      getWalletPersistenceQuarantine: async () => quarantine,
      hasWalletDb: async () => false
    },
    '@/store/wallet-store': {
      waitForHydration: async () => {},
      useWalletStore: {
        getState: () => ({
          currentWalletId: 'wallet-a',
          currentAccountId: 'account-a',
          currentNetwork: 'mainnet',
          getWallet: id => (id === wallet.id ? wallet : null)
        })
      }
    },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getWalletSyncState: () => storedSyncState ?? { syncReason: null },
          getBalance: () => null,
          setWalletSyncStateFor: (_network, _walletId, state) => {
            syncStates.push(state)
            storedSyncState = { ...storedSyncState, ...state }
          }
        })
      }
    },
    '../wallet/credential-session': {
      credentialSession: { hasUnlockSession: async () => hasSession }
    }
  }
  setupChrome(messages)
  return {
    scheduler: loadScheduler(dependencies),
    wallet,
    setQuarantine: value => {
      quarantine = value
    },
    setSessionActive: value => {
      hasSession = value
    },
    getInitializationCount: () => initializationCount,
    syncStates,
    messages
  }
}

test('returns the persisted checkpoint before the first sync event in a new background session', () => {
  const storedSyncState = {
    isSyncing: false,
    syncProgress: 11,
    currentHeight: 199,
    lastPersistedHeight: 180,
    latestHeight: 1000,
    etaMs: null,
    syncReason: null
  }
  const { scheduler } = createSchedulerHarness({ storedSyncState })
  assert.deepEqual(scheduler.getSyncState(), {
    ...storedSyncState,
    network: 'mainnet',
    walletId: 'wallet-a',
    accountId: 'account-a',
    balance: null,
    transactionHistoryRefreshFailed: false
  })

  Object.assign(storedSyncState, {
    isSyncing: false,
    syncProgress: 100,
    currentHeight: 1000,
    latestHeight: 1000
  })
  assert.equal(scheduler.getSyncState().currentHeight, 1000)
  assert.equal(scheduler.getSyncState().lastPersistedHeight, 180)
  assert.equal(scheduler.getSyncState().syncProgress, 100)
})

test('sync snapshots keep transaction history refresh failures scoped to the requested account', () => {
  const failures = new Set()
  const scheduler = loadScheduler({
    '../chains/zcash/zcash-wallet-runtime': {
      backgroundZcashWalletRuntime: {
        getNetwork: () => 'mainnet',
        hasTransactionHistoryRefreshFailure: (walletId, accountId) =>
          failures.has(`${walletId}:${accountId}`)
      }
    },
    '@/store/wallet-store': {
      useWalletStore: {
        getState: () => ({
          currentWalletId: 'wallet-a',
          currentAccountId: 'account-a',
          currentNetwork: 'mainnet',
          getWallet: () => ({
            accounts: [
              { id: 'account-a', enabledNetworks: {} },
              { id: 'account-b', enabledNetworks: {} }
            ]
          })
        })
      }
    },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled: () => true },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getWalletSyncState: () => ({ syncReason: null }),
          getBalance: () => null
        })
      }
    }
  })
  assert.equal(
    scheduler.getSyncState('wallet-a', 'account-a').transactionHistoryRefreshFailed,
    false
  )
  failures.add('wallet-a:account-a')
  assert.equal(
    scheduler.getSyncState('wallet-a', 'account-a').transactionHistoryRefreshFailed,
    true
  )
  assert.equal(
    scheduler.getSyncState('wallet-a', 'account-b').transactionHistoryRefreshFailed,
    false
  )
  failures.delete('wallet-a:account-a')
  assert.equal(
    scheduler.getSyncState('wallet-a', 'account-a').transactionHistoryRefreshFailed,
    false
  )
})

test('a wallet with Zcash disabled cannot start foreground or transaction catch-up sync', async () => {
  const { scheduler, wallet } = createSchedulerHarness()
  wallet.accounts[0].networkSelections = { mainnet: ['evm'] }
  let scheduled = 0
  scheduler.scheduleRun = () => scheduled++

  scheduler.onRequestSync()
  assert.equal(scheduled, 0)
  assert.equal(await scheduler.runTransactionCatchUp('mainnet', 'wallet-a', 'account-a'), 'skipped')
})

test('quarantined wallet stays idle until explicit recovery removes its marker', async () => {
  const harness = createSchedulerHarness()
  harness.setQuarantine({
    snapshotQuarantined: false,
    journalQuarantined: true,
    reasons: ['journal-without-snapshot']
  })

  await harness.scheduler.run()
  await harness.scheduler.run()
  harness.setQuarantine({ snapshotQuarantined: true, journalQuarantined: false })
  await harness.scheduler.run()
  assert.equal(harness.getInitializationCount(), 0)
  assert.equal(harness.scheduler.getSyncState('wallet-a').isSyncing, false)
  assert.equal(harness.syncStates.at(-1).syncReason, 'wallet_state_error')
  assert.equal(harness.syncStates.at(-1).isSyncing, false)
  assert.equal(harness.messages.at(-1).syncReason, 'wallet_state_error')

  harness.setQuarantine(null)
  harness.setSessionActive(false)
  await harness.scheduler.run()
  assert.equal(harness.getInitializationCount(), 1)
})

test('a recoverable journal quarantine reaches normal sync initialization without a wallet state error', async () => {
  const harness = createSchedulerHarness()
  harness.setSessionActive(false)
  harness.setQuarantine({
    snapshotQuarantined: false,
    journalQuarantined: true,
    reasons: ['journal-replay-failed']
  })

  await harness.scheduler.run()

  assert.equal(harness.getInitializationCount(), 1)
  assert.equal(
    harness.syncStates.some(state => state.syncReason === 'wallet_state_error'),
    false
  )
})

test('settlement waits for broadcast catch-up and account operations', async () => {
  const { scheduler } = createSchedulerHarness()
  let startFirstScan
  let finishFirstScan
  const firstStarted = new Promise(resolve => {
    startFirstScan = resolve
  })
  const firstFinished = new Promise(resolve => {
    finishFirstScan = resolve
  })
  const scannedTargets = []
  scheduler.runSyncForWallet = async (
    _walletId,
    _accountId,
    _passive,
    _transaction,
    _routine,
    requiredHeight
  ) => {
    scannedTargets.push(requiredHeight)
    if (scannedTargets.length === 1) {
      startFirstScan()
      await firstFinished
    }
    return 'completed'
  }

  const first = scheduler.runTransactionCatchUp('mainnet', 'wallet-a', 'account-a')
  await firstStarted
  const duplicate = scheduler.runTransactionCatchUp('mainnet', 'wallet-a', 'account-a')
  const second = scheduler.runTransactionSettlement('mainnet', 'wallet-a', 'account-a', 21)
  scheduler.pauseForTx()
  finishFirstScan()
  assert.deepEqual(await Promise.all([first, duplicate]), ['completed', 'completed'])
  assert.deepEqual(scannedTargets, [undefined])
  scheduler.resumeAfterTx()
  assert.equal(await second, 'partial')
  assert.deepEqual(scannedTargets, [undefined, 21])
  assert.equal(await scheduler.runTransactionCatchUp('testnet', 'wallet-a', 'account-a'), 'skipped')
})

test('sync snapshot reads the current background balance for the requested account and network', () => {
  const wallets = [
    { id: 'wallet-a', accounts: [{ id: 'account-a' }, { id: 'account-b' }] },
    { id: 'wallet-b', accounts: [{ id: 'account-a' }] }
  ]
  const selected = {
    currentWalletId: 'wallet-a',
    currentAccountId: 'account-a',
    currentNetwork: 'mainnet',
    getWallet: id => wallets.find(wallet => wallet.id === id) ?? null
  }
  const balances = new Map([
    ['mainnet_wallet-a_account-a', { total: '0' }],
    ['mainnet_wallet-a_account-b', { total: '9' }],
    ['mainnet_wallet-b_account-a', { total: '6' }],
    ['testnet_wallet-a_account-a', { total: '5' }]
  ])
  const scheduler = loadScheduler({
    '../chains/zcash/zcash-wallet-runtime': {
      backgroundZcashWalletRuntime: {
        getNetwork: () => 'mainnet',
        hasTransactionHistoryRefreshFailure: () => false
      }
    },
    '@/store/wallet-store': { useWalletStore: { getState: () => selected } },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getWalletSyncState: () => ({ syncReason: null }),
          getBalance: (network, walletId, accountId) =>
            balances.get(`${network}_${walletId}_${accountId}`) ?? null
        })
      }
    }
  })
  assert.equal(scheduler.getSyncState('wallet-a', 'account-a').balance.total, '0')
  assert.equal(scheduler.getSyncState('wallet-a', 'account-b').balance.total, '9')
  assert.equal(scheduler.getSyncState('wallet-b', 'account-a').balance.total, '6')
  assert.equal('balance' in scheduler.getSyncState('wallet-a', 'missing'), false)
  assert.equal(scheduler.getSyncState().balance.total, '0')

  wallets[0].accounts[0].networkSelections = { mainnet: ['evm'] }
  assert.equal('balance' in scheduler.getSyncState('wallet-a', 'account-a'), false)
  assert.equal(scheduler.getSyncState('wallet-a', 'account-a').isSyncing, false)
  assert.equal(scheduler.getSyncState('wallet-a', 'account-a').syncEnabled, false)

  selected.currentAccountId = null
  assert.equal('balance' in scheduler.getSyncState(), false)
})

function deferred() {
  let resolve
  const promise = new Promise(done => {
    resolve = done
  })
  return { promise, resolve }
}

function createPauseScheduler(overrides = {}) {
  setupChrome()
  const runtime = {
    finishSyncPreflight: () => {},
    ensureWalletReadyForSync: async () => true,
    waitForWalletReady: async () => true,
    syncBlocks: async () => ({ status: 'completed' }),
    refreshBalances: async () => {},
    refreshWalletTransactionHistoriesFromWasm: async () => {},
    backfillTransparentHistory: async () => {},
    refreshBonsaiBalance: async () => {},
    initialize: async () => {},
    isLocked: () => false,
    needsSyncCredential: () => false,
    getNetwork: () => 'testnet',
    isWalletSyncing: () => false,
    ...overrides.runtime
  }
  const noop = () => {}
  const wallets = [
    { id: 'wallet', accounts: [overrides.account ?? { id: 'account' }] },
    { id: 'wallet-other', accounts: [{ id: 'other-account' }] }
  ]
  return loadScheduler({
    '../chains/zcash/zcash-wallet-runtime': { backgroundZcashWalletRuntime: runtime },
    '@/lib/logger': {
      logger: { log: noop, warn: noop, error: noop, getWalletLabel: id => id }
    },
    '@/lib/indexed-db': {
      getWalletPersistenceQuarantine: async () => null,
      hasWalletDb: overrides.hasWalletDb ?? (async () => false)
    },
    '@/lib/sync-abort': {
      clearSyncAbort: overrides.clearSyncAbort ?? (async () => {}),
      signalSyncAbort: overrides.signalSyncAbort ?? (async () => {})
    },
    '@/config/wallet': {
      WALLET_CONFIG: {
        SYNC: { ...WALLET_CONFIG.SYNC, INIT_READY_TIMEOUT_MS: 1000, MAX_BLOCKING_WAIT_MS: 1000 }
      }
    },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({ getBalance: overrides.getBalance ?? (() => null) })
      }
    },
    '@/store/wallet-store': {
      waitForHydration: async () => {},
      useWalletStore: {
        getState: () => ({
          currentWalletId: 'wallet',
          currentAccountId: 'account',
          currentNetwork: 'testnet',
          wallets,
          getWallet: id => wallets.find(wallet => wallet.id === id) ?? null
        })
      }
    },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    '../wallet/credential-session': {
      credentialSession: { hasUnlockSession: overrides.hasUnlockSession ?? (async () => true) }
    },
    '../../services/chains/zcash/pending-zcash-tx': {
      hasPendingZcashTxForWallet: overrides.hasPendingZcashTxForWallet ?? (async () => false)
    },
    '@/infrastructure/zcash/wallet-core': { isRetryableWalletRpcError: () => false },
    '@/core/zcash/wallet-rpc-errors': { bonsaiQueryFailure },
    '@/core/zcash/transfer-result': { ZcashSyncRequiredError },
    '@/lib/errors': { isRpcEndpointError: overrides.isRpcEndpointError ?? (() => false) }
  })
}

test('expired Bonsai debits require a fresh balance even without pending credits', async () => {
  let bonsaiAccount = { confirmedZats: '2', pendingZats: '0' }
  let available = false
  const scheduler = createPauseScheduler({
    getBalance: () => ({ bonsaiAccount }),
    runtime: {
      refreshBonsaiBalance: async (walletId, signal, height) => {
        assert.equal(height, 21)
        if (available) bonsaiAccount = { confirmedZats: '12', pendingZats: '0' }
      }
    }
  })
  assert.equal(await scheduler.settleExpiredBonsaiSend('wallet', 'account', 21), false)
  available = true
  assert.equal(await scheduler.settleExpiredBonsaiSend('wallet-other', 'other-account', 21), false)
  assert.equal(await scheduler.settleExpiredBonsaiSend('wallet', 'account', 21), true)
})

test(
  'settlement rechecks pending Bonsai funds without blocking transaction completion',
  { timeout: 5000 },
  async context => {
    const started = deferred()
    const release = deferred()
    const heights = []
    const scheduler = createPauseScheduler({
      getBalance: () => ({ bonsaiAccount: { pendingZats: '5' } }),
      runtime: {
        getWalletScannedHeight: () => 21,
        refreshBonsaiBalance: async (walletId, signal, height) => {
          assert.equal(walletId, 'wallet')
          heights.push(height)
          if (heights.length === 1) {
            started.resolve(signal)
            await release.promise
          }
          if (heights.length <= 2) throw new ZcashSyncRequiredError()
          if (heights.length === 3) throw new Error('History unavailable')
        }
      }
    })
    context.mock.timers.enable({ apis: ['setTimeout'] })
    const settled = scheduler.runTransactionSettlement('testnet', 'wallet', 'account', 21)
    const signal = await started.promise
    assert.equal(await settled, 'completed')
    assert.equal(scheduler.requestPassiveSync(), false)
    assert.equal(signal.aborted, false)
    release.resolve()
    await new Promise(resolve => setImmediate(resolve))
    const pollMs = WALLET_CONFIG.SYNC.BACKGROUND_POLL_MINUTES * 60_000
    for (const delay of [WALLET_CONFIG.SYNC.INIT_RETRY_DELAY_MS, pollMs, pollMs]) {
      context.mock.timers.tick(delay)
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.deepEqual(heights, [21, 21, 21, undefined])
  }
)

test(
  'Bonsai discovery survives a transparent history failure and a transaction pause',
  { timeout: 5000 },
  async () => {
    const started = deferred()
    const release = deferred()
    const discovered = []
    const scheduler = createPauseScheduler({
      runtime: {
        backfillTransparentHistory: async () => {
          throw new Error('Transparent index unavailable')
        },
        refreshBonsaiBalance: async (walletId, signal) => async () => {
          started.resolve(signal)
          await release.promise
          if (!signal.aborted) discovered.push(walletId)
        }
      }
    })
    scheduler.onRequestSync()
    const signal = await started.promise
    scheduler.pauseForTx()
    release.resolve()
    assert.equal(signal.aborted, true)
    assert.equal(await scheduler.waitForActiveSyncIdle(1000), true)
    assert.deepEqual(discovered, [])
    scheduler.resumeAfterTx()
    assert.equal(await scheduler.waitForActiveSyncIdle(1000), true)
    assert.deepEqual(discovered, ['wallet'])
  }
)

test('the next periodic scan can use the wallet snapshot after locking cancels an active scan', async () => {
  const foregroundStarted = deferred()
  const foregroundStopped = deferred()
  const scans = []
  let sessionActive = true
  const scheduler = createPauseScheduler({
    hasUnlockSession: async () => sessionActive,
    hasWalletDb: async () => true,
    runtime: {
      isLocked: () => !sessionActive,
      syncBlocks: async (walletId, accountId, { signal, priority }) => {
        scans.push({ walletId, accountId, priority, sessionActive })
        if (priority === 'foreground') {
          foregroundStarted.resolve(signal)
          await foregroundStopped.promise
        }
        return { status: signal.aborted ? 'aborted' : 'completed' }
      }
    }
  })

  scheduler.onRequestSync()
  const foregroundSignal = await foregroundStarted.promise
  sessionActive = false
  scheduler.pauseForTx()
  try {
    scheduler.abortSync()
    assert.equal(foregroundSignal.aborted, true)
    assert.equal(scheduler.requestPassiveSync(), false)
  } finally {
    foregroundStopped.resolve()
    assert.equal(await scheduler.waitForActiveSyncIdle(1000), true)
    scheduler.resumeAfterTx()
  }

  const outcomes = []
  scheduler.onPassiveSyncOutcome = status => outcomes.push(status)
  assert.equal(scheduler.requestPassiveSync(), true)
  assert.equal(await scheduler.waitForActiveSyncIdle(1000), true)
  assert.deepEqual(scans, [
    { walletId: 'wallet', accountId: 'account', priority: 'foreground', sessionActive: true },
    { walletId: 'wallet', accountId: 'account', priority: 'background', sessionActive: false }
  ])
  assert.deepEqual(outcomes, ['completed'])
})

test('payment waits for the active batch to commit, then releases sync even after a failed quote', async () => {
  const started = deferred()
  const commit = deferred()
  const resumed = deferred()
  let scans = 0
  const scheduler = createPauseScheduler({
    runtime: {
      syncBlocks: async (_wallet, _account, options) => {
        if (++scans === 1) {
          started.resolve(options)
          await commit.promise
          return { status: 'partial' }
        }
        resumed.resolve()
        return { status: 'completed' }
      }
    }
  })
  scheduler.onRequestSync()
  const batch = await started.promise
  await scheduler.withPaymentWindow('wallet-other', async () => {})
  assert.equal(batch.yieldSignal.aborted, false)
  let entered = false
  const pending = scheduler.withPaymentWindow('wallet', async () => {
    entered = true
    assert.equal(scans, 1)
    throw new Error('Quote unavailable')
  })
  assert.equal(batch.signal.aborted, false)
  assert.equal(batch.yieldSignal.aborted, true)
  assert.equal(entered, false)
  commit.resolve()
  await assert.rejects(pending, /Quote unavailable/)
  assert.equal(entered, true)
  await waitForSharedPromise(resumed.promise, AbortSignal.timeout(1000))
  assert.equal(await scheduler.waitForActiveSyncIdle(1000), true)
})

test('NU8 catch-up queued during concurrent quotes waits for both payment windows', async () => {
  const started = deferred()
  const release = deferred()
  let scans = 0
  const scheduler = createPauseScheduler({
    runtime: {
      getWalletScannedHeight: () => 21,
      syncBlocks: async () => {
        scans++
        return { status: 'completed' }
      }
    }
  })
  const maximum = scheduler.withPaymentWindow('wallet', async () => {
    started.resolve()
    await release.promise
  })
  await started.promise
  await scheduler.withPaymentWindow('wallet', async () => {})
  const catchUp = scheduler.runTransactionSettlement('testnet', 'wallet', 'account', 21)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(scans, 0)
  release.resolve()
  await maximum
  assert.equal(await waitForSharedPromise(catchUp, AbortSignal.timeout(1000)), 'completed')
  assert.equal(scans, 1)
})

test('a recovery checkpoint blocks transactions only for its own wallet', async () => {
  const { scheduler } = createSchedulerHarness()
  const checkpoint = deferred()
  const recovery = scheduler.runRecoveryStep('wallet-a', () => checkpoint.promise)
  scheduler.pauseForTx()
  try {
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet-other', 500), true)
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet-a', 10), false)
  } finally {
    checkpoint.resolve()
    await recovery
    scheduler.resumeAfterTx()
  }
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet-a', 500), true)
})

test('a transaction pause signals the recovery step and holds its retry until the send ends', async () => {
  const { scheduler } = createSchedulerHarness()
  const started = deferred()
  const finish = deferred()
  const first = scheduler.runRecoveryStep('wallet-a', async signal => {
    started.resolve(signal)
    await finish.promise
  })
  const signal = await started.promise
  let retryStarted = false
  scheduler.pauseForTx()
  const retry = scheduler.runRecoveryStep('wallet-a', async retrySignal => {
    assert.equal(retrySignal.aborted, false)
    retryStarted = true
  })
  assert.equal(signal.aborted, true)
  finish.resolve()
  await first
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet-a', 500), true)
  assert.equal(retryStarted, false)
  scheduler.resumeAfterTx()
  await retry
  assert.equal(retryStarted, true)
})

test('automatic settlement waits for foreground sync, yields to new foreground work, and coalesces wallet scans', async () => {
  const firstForeground = deferred()
  const finishForeground = deferred()
  const firstSettlement = deferred()
  const scans = []
  const scheduler = createPauseScheduler({
    runtime: {
      getWalletScannedHeight: () => 20,
      syncBlocks: async (walletId, _accountId, { signal, priority, maxDurationMs }) => {
        scans.push(walletId)
        if (scans.length === 1) {
          firstForeground.resolve(signal)
          await finishForeground.promise
        } else if (scans.length === 2) {
          assert.equal(priority, 'background')
          assert.ok(maxDurationMs > 0)
          firstSettlement.resolve(signal)
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
          return { status: 'completed' }
        }
        return { status: 'completed' }
      }
    }
  })

  scheduler.onRequestSync()
  const foregroundSignal = await firstForeground.promise
  const settle = height =>
    scheduler.runTransactionSettlement('testnet', 'wallet-other', 'other-account', height)
  const first = settle(19)
  const duplicate = settle(21)
  assert.equal(foregroundSignal.aborted, false)
  assert.deepEqual(scans, ['wallet'])

  finishForeground.resolve()
  const settlementSignal = await firstSettlement.promise
  scheduler.onRequestSync()
  assert.equal(settlementSignal.aborted, true)
  assert.deepEqual(await Promise.all([first, duplicate]), ['aborted', 'aborted'])
  assert.deepEqual(await Promise.all([settle(19), settle(21)]), ['completed', 'partial'])
  assert.deepEqual(scans, ['wallet', 'wallet-other', 'wallet', 'wallet-other'])
})

test('pausing a settlement releases readiness wait without starting a scan on a late reply', async () => {
  const entered = deferred()
  const ready = deferred()
  let scans = 0
  const scheduler = createPauseScheduler({
    runtime: {
      waitForWalletReady: () => {
        entered.resolve()
        return ready.promise
      },
      syncBlocks: async () => {
        scans++
        return { status: 'completed' }
      }
    }
  })
  const task = scheduler.runTransactionSettlement('testnet', 'wallet-other', 'other-account', 20)
  await entered.promise
  scheduler.pauseForTx()
  try {
    assert.ok(await scheduler.waitForActiveSyncIdle(500))
    assert.equal(await task, 'skipped')
    ready.resolve(true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(scans, 0)
  } finally {
    ready.resolve(true)
    scheduler.resumeAfterTx()
  }
})

test('a paused partial scan releases its wallet without waiting for history I/O', async () => {
  const started = deferred()
  const done = deferred()
  let balanceRefreshes = 0
  let historyRefreshes = 0
  const scheduler = createPauseScheduler({
    runtime: {
      syncBlocks: async () => {
        started.resolve()
        return done.promise
      },
      refreshBalances: async () => balanceRefreshes++,
      refreshWalletTransactionHistoriesFromWasm: async () => {
        historyRefreshes++
        return new Promise(() => {})
      }
    }
  })
  const task = scheduler.runSyncForWallet('wallet', 'account')
  await started.promise
  scheduler.pauseForTx()
  done.resolve({ status: 'partial' })
  assert.equal(
    await Promise.race([task, new Promise(resolve => setImmediate(() => resolve('blocked')))]),
    'partial'
  )
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
  assert.equal(balanceRefreshes, 0)
  assert.equal(historyRefreshes, 0)
  let retriggers = 0
  scheduler.scheduleRun = () => retriggers++
  scheduler.resumeAfterTx()
  assert.equal(retriggers, 1)
})

test('transactions that start during async preflight prevent the scan', async () => {
  for (const stage of ['initialize', 'hasUnlockSession', 'waitForWalletReady']) {
    const started = deferred()
    const release = deferred()
    let scans = 0
    const pauseAtStage = async () => {
      started.resolve()
      await release.promise
      return true
    }
    const scheduler = createPauseScheduler({
      hasUnlockSession: stage === 'hasUnlockSession' ? pauseAtStage : undefined,
      runtime: {
        ...(stage === 'initialize' ? { initialize: pauseAtStage } : {}),
        ...(stage === 'waitForWalletReady' ? { waitForWalletReady: pauseAtStage } : {})
      }
    })
    scheduler.runSyncForWallet = async () => {
      scans++
      return 'completed'
    }
    scheduler.foregroundWalletId = 'wallet'
    const run = scheduler.run()
    await started.promise
    scheduler.pauseForTx()
    try {
      if (stage === 'waitForWalletReady') {
        assert.equal(await scheduler.waitForActiveSyncIdle(500), true)
      }
    } finally {
      release.resolve()
      await run
      scheduler.resumeAfterTx()
    }
    assert.equal(scans, 0, stage)
  }
})

test('a hard pause cancels a routine scan and leaves the next attempt to the periodic probe', async () => {
  const started = deferred()
  const checkpoint = deferred()
  let hardAborts = 0
  let scans = 0
  const scheduler = createPauseScheduler({
    signalSyncAbort: async () => hardAborts++,
    runtime: {
      syncBlocks: async (_walletId, _accountId, options) => {
        scans++
        assert.equal(options.routine, true)
        started.resolve(options.signal)
        await checkpoint.promise
        return { status: 'partial' }
      }
    }
  })
  assert.equal(scheduler.requestPassiveSync(), true)
  const signal = await started.promise
  assert.equal(signal.aborted, false)
  scheduler.pauseForTx()
  assert.equal(signal.aborted, true)
  assert.equal(hardAborts, 0)
  checkpoint.resolve()
  assert.equal(await scheduler.waitForActiveSyncIdle(500), true)
  scheduler.resumeAfterTx()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(scans, 1)
})

test('a pause during balance refresh prevents later history I/O', async () => {
  const started = deferred()
  const done = deferred()
  let historyRefreshes = 0
  const scheduler = createPauseScheduler({
    runtime: {
      syncBlocks: async (_walletId, _accountId, options) => {
        await options.refreshBalancesBeforeCompletion()
        return { status: 'completed' }
      },
      refreshBalances: async () => {
        started.resolve()
        await done.promise
      },
      refreshWalletTransactionHistoriesFromWasm: async () => historyRefreshes++
    }
  })
  const task = scheduler.runSyncForWallet('wallet', 'account')
  await started.promise
  scheduler.pauseForTx()
  done.resolve()
  assert.equal(await task, 'completed')
  assert.equal(historyRefreshes, 0)
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
})

test('scans and transparent history proceed while removal waits for the scoped Bonsai probe to exit', async () => {
  const release = deferred()
  const probes = []
  const account = { id: 'account' }
  const transparent = deferred()
  let balance = 0
  const scheduler = createPauseScheduler({
    account,
    runtime: {
      syncBlocks: async (_wallet, _account, options) => {
        options.scheduleBonsaiAddresses()
        return { status: 'completed' }
      },
      initializeBonsaiAddresses: async (_wallet, _account, signal) => {
        probes.push(signal)
        await release.promise
      },
      refreshBonsaiBalance: async () => {
        balance++
      },
      backfillTransparentHistory: async () => {
        transparent.resolve()
      }
    }
  })
  await scheduler.run()
  await transparent.promise
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(balance, 0)
  account.networkAddresses = { testnet: { bonsai: 'existing' } }
  await scheduler.run()
  assert.equal(probes.length, 1)
  assert.equal(balance, 1)
  scheduler.pauseForTx()
  await scheduler.prepareAccountRemoval('wallet-other')
  await scheduler.prepareWalletRemoval('wallet-other')
  assert.equal(probes[0].aborted, false)
  const removal = scheduler.prepareWalletRemoval('wallet')
  assert.equal(probes[0].aborted, true)
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 10), false)
  release.resolve()
  await removal
  scheduler.resumeAfterTx()
  assert.equal(await scheduler.waitForActiveSyncIdle(100), true)
})

test('wallet removal leaves another scan alone and rejects a target that cannot stop', async () => {
  const started = deferred()
  const stopped = deferred()
  const scheduler = createPauseScheduler({
    runtime: {
      syncBlocks: async (_wallet, _account, { signal }) => {
        started.resolve(signal)
        return stopped.promise
      }
    }
  })
  const scan = scheduler.runSyncForWallet('wallet', 'account')
  const signal = await started.promise
  const wait = scheduler.waitForWalletSyncIdle.bind(scheduler)
  scheduler.waitForWalletSyncIdle = (walletId, timeoutMs) => {
    assert.equal(timeoutMs, 15_000)
    return wait(walletId, 10)
  }
  try {
    await scheduler.prepareWalletRemoval('wallet-other')
    assert.equal(signal.aborted, false)
    await assert.rejects(
      scheduler.prepareWalletRemoval('wallet'),
      /Wallet sync did not stop before removal/
    )
    assert.equal(signal.aborted, true)
  } finally {
    stopped.resolve({ status: 'aborted' })
    await scan
  }
})

test('wallet abort signals are scoped and idle waits for the unfinished scan', async () => {
  const started = deferred()
  const scans = new Map([
    ['wallet', deferred()],
    ['wallet-other', deferred()]
  ])
  const signals = new Map()
  const scheduler = createPauseScheduler({
    runtime: {
      syncBlocks: async (walletId, _accountId, options) => {
        signals.set(walletId, options.signal)
        if (signals.size === 2) started.resolve()
        return scans.get(walletId).promise
      }
    }
  })

  const first = scheduler.runSyncForWallet('wallet', 'account')
  const second = scheduler.runSyncForWallet('wallet-other', 'other-account')
  await started.promise

  scheduler.abortSync('wallet')
  assert.equal(signals.get('wallet').aborted, true)
  assert.equal(signals.get('wallet-other').aborted, false)
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 20), false)

  scheduler.abortNonCurrentSyncs('wallet')
  assert.equal(signals.get('wallet-other').aborted, true)
  scans.get('wallet').resolve({ status: 'aborted' })
  scans.get('wallet-other').resolve({ status: 'aborted' })
  assert.deepEqual(await Promise.all([first, second]), ['aborted', 'aborted'])
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet-other', 100), true)

  const previousSignal = signals.get('wallet')
  assert.equal(await scheduler.runSyncForWallet('wallet', 'account'), 'aborted')
  assert.notEqual(signals.get('wallet'), previousSignal)
  assert.equal(signals.get('wallet').aborted, false)
})

for (const failure of ['outcome', 'throw']) {
  test(`a paused scan releases its lane after a network failure (${failure})`, async () => {
    const started = deferred()
    const done = deferred()
    const scheduler = createPauseScheduler({
      runtime: {
        getNetwork: () => 'mainnet',
        syncBlocks: async () => {
          started.resolve()
          await done.promise
          if (failure === 'throw') throw new Error('gRPC transport error')
          return { status: 'failed', reason: 'network_error' }
        }
      },
      isRpcEndpointError: error => String(error).includes('gRPC')
    })
    const task = scheduler.runSyncForWallet('wallet', 'account')
    await started.promise
    scheduler.pauseForTx()
    scheduler.abortSync('wallet')
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 20), false)
    done.resolve()
    assert.equal(await task, 'failed')
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
    scheduler.scheduleRun = () => {}
    scheduler.resumeAfterTx()
  })
}

test('an already paused scan preserves its abort marker and never starts recovery', async () => {
  let abortClears = 0
  let recoveries = 0
  const scheduler = createPauseScheduler({
    clearSyncAbort: async () => abortClears++,
    runtime: { ensureWalletReadyForSync: async () => recoveries++ }
  })
  scheduler.pauseForTx()
  assert.equal(await scheduler.runSyncForWallet('wallet', 'account'), 'skipped')
  assert.equal(abortClears, 0)
  assert.equal(recoveries, 0)
})

for (const stage of [
  'clearSyncAbort',
  'ensureWalletReadyForSync',
  'waitForWalletReady',
  'hasPendingZcashTxForWallet'
]) {
  test(`a pause while awaiting ${stage} prevents a later scan`, async () => {
    const started = deferred()
    const done = deferred()
    let scans = 0
    const blockedStage = async () => {
      started.resolve()
      await done.promise
      return true
    }
    const scheduler = createPauseScheduler({
      ...(stage === 'clearSyncAbort' ? { clearSyncAbort: blockedStage } : {}),
      ...(stage === 'hasPendingZcashTxForWallet'
        ? { hasPendingZcashTxForWallet: blockedStage }
        : {}),
      runtime: {
        ...(['ensureWalletReadyForSync', 'waitForWalletReady'].includes(stage)
          ? { [stage]: blockedStage }
          : {}),
        syncBlocks: async () => {
          scans++
          return { status: 'completed' }
        }
      }
    })
    const task = scheduler.runSyncForWallet('wallet', 'account')
    await started.promise
    scheduler.pauseForTx()
    done.resolve()
    assert.equal(await task, 'skipped')
    assert.equal(scans, 0)
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
  })
}
