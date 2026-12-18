import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { isSyncOccupyingWallet } from '../../../src/background/sync-status-policy.ts'
import {
  WalletRecoveryBusyError,
  withWalletRecovery
} from '../../../src/background/zcash-recovery.ts'
import {
  mapWasmAccountBalanceToZcashBalance,
  zeroZcashBalance
} from '../../../src/core/wallet/balance-summary.ts'
import {
  getFullZcashRecoveryBirthdayHeight,
  isValidZcashBirthdayHeight
} from '../../../src/core/wallet/birthday-height.ts'
import { WALLET_CONFIG, ZEC_DECIMALS } from '../../../src/config/wallet.ts'
import { parseAccountHistoryBatch } from '../../../src/core/worker/account-history.ts'
import * as bonsai from '../../../src/core/zcash/bonsai.ts'
import {
  runSpendabilitySnapshotRefresh,
  runWithSpendabilityRecovery
} from '../../../src/core/wallet/spendability-recovery.ts'
import { safeBig } from '../../../src/lib/big.ts'
import { isAccountNetworkEnabled } from '../../../src/core/wallet/account-network-selection.ts'
import { lightwalletd } from '../../../src/infrastructure/chains/zcash/lightwalletd-client.ts'
import { isRpcEndpointError } from '../../../src/lib/errors.ts'
import { getZcashRpcPoolKey } from '../../../src/lib/runtime-network.ts'
import { bonsaiQueryFailure } from '../../../src/core/zcash/wallet-rpc-errors.ts'
import { ZcashSyncRequiredError } from '../../../src/core/zcash/transfer-result.ts'
import { waitForSharedPromise } from '../../../src/lib/async-utils.ts'

const require = createRequire(import.meta.url)
const typescript = require('typescript')

function deferred() {
  let resolve
  const promise = new Promise(r => {
    resolve = r
  })
  return { promise, resolve }
}

function createRuntime(overrides = {}) {
  const network = overrides.network ?? 'mainnet'
  const wallet = { id: 'wallet', accounts: [{ id: 'account', derivationIndex: 0 }] }
  const walletState = {
    wallets: [wallet],
    currentWalletId: wallet.id,
    currentAccountId: 'account',
    currentNetwork: network,
    setCurrentNetwork() {},
    getWallet: id => (id === wallet.id ? wallet : null),
    getAccount: (id, accountId) =>
      id === wallet.id ? (wallet.accounts.find(account => account.id === accountId) ?? null) : null
  }
  const oldBalance = { total: '0.002', available: '0' }
  const accountData = {
    balances: new Map([['mainnet_wallet_account', oldBalance]]),
    getBalance: (network, walletId, accountId) =>
      accountData.balances.get(`${network}_${walletId}_${accountId}`) ?? null,
    getWalletSyncState: () => ({ isSyncing: false, syncProgress: 0, currentHeight: 99 })
  }
  const events = []
  const source = readFileSync(
    new URL('../../../src/background/zcash-wallet-runtime.ts', import.meta.url),
    'utf8'
  )
  const { outputText } = typescript.transpileModule(source, {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022
    }
  })
  const dependencies = {
    '@/store/wallet-store': {
      useWalletStore: { getState: () => walletState },
      async prepareWalletStoreForUse() {},
      async flushWalletStore() {}
    },
    '@/core/wallet/secure-storage': {
      SecureStorage: {
        async getLoginAttempts() {
          return { isLocked: false }
        },
        async resetLoginAttempts() {},
        async saveLastActivityTime() {}
      }
    },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => accountData,
        persist: {
          hasHydrated: () => false,
          async rehydrate() {
            events.push('rehydrate')
          }
        }
      },
      buildAccountKey: (network, walletId, accountId) => `${network}_${walletId}_${accountId}`
    },
    '@/lib/runtime-network': {
      DEFAULT_NETWORK: network,
      getNetworkConfig:
        overrides.getNetworkConfig ?? (() => ({ rpcUrl: 'https://example.invalid' })),
      getZcashRpcPoolKey
    },
    '@/core/zcash/wallet-rpc-errors': { bonsaiQueryFailure },
    '@/core/zcash/transfer-result': { ZcashSyncRequiredError },
    '@/lib/errors': { isRpcEndpointError },
    '@/lib/async-utils': { waitForSharedPromise },
    '@/infrastructure/chains/rpc-endpoints': { async ensureRpcEndpointPreferencesLoaded() {} },
    '@/infrastructure/chains/zcash/lightwalletd-client': {
      lightwalletd: overrides.lightwalletd ?? (() => ({ getLatestBlockHeight: async () => 100 }))
    },
    '@/lib/logger': {
      logger: {
        log() {},
        warn() {},
        error() {},
        refreshCache() {}
      }
    },
    '@/core/wallet/balance-summary': { mapWasmAccountBalanceToZcashBalance, zeroZcashBalance },
    '@/core/wallet/birthday-height': {
      getFullZcashRecoveryBirthdayHeight,
      isValidZcashBirthdayHeight
    },
    '@/lib/indexed-db': {
      loadTransactions: async () => [],
      hasWalletDb: overrides.hasWalletDb,
      getWalletPersistenceQuarantine: overrides.getWalletPersistenceQuarantine
    },
    '@/lib/sync-job-store': { syncJobStore: overrides.syncJobStore },
    '@/lib/wallet-metadata-storage': { clearWalletHistoryJobs: overrides.clearWalletHistoryJobs },
    '@/lib/sync-abort': { async clearSyncAbort() {}, signalSyncAbort: overrides.signalSyncAbort },
    '@/core/worker/account-history': { parseAccountHistoryBatch },
    '@/core/worker/client': {
      getWorkerClient:
        overrides.getWorkerClient ?? (() => ({ abortPendingInit() {}, clearUnhealthy() {} }))
    },
    '@/core/wallet/spendability-recovery': {
      runSpendabilitySnapshotRefresh,
      runWithSpendabilityRecovery
    },
    '@/lib/big': { safeBig },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    '@/config/wallet': { WALLET_CONFIG, ZEC_DECIMALS },
    './sync-status-policy': { isSyncOccupyingWallet },
    './zcash-recovery': { WalletRecoveryBusyError, withWalletRecovery },
    '@/core/zcash/bonsai': bonsai,
    '@/infrastructure/persistence/repositories/local-activity': {
      writeLocalActivity: async () => ({ transactions: [] })
    },
    './zcash-mempool-activity': { reconcileMempoolReceives: async () => [] },
    './transaction-recipient-recovery': {
      TransactionRecipientRecovery: class {}
    }
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(
    specifier => dependencies[specifier] ?? {},
    module,
    module.exports
  )
  const runtime = new module.exports.BackgroundZcashWalletRuntime()
  runtime.currentWalletId = wallet.id
  runtime.assertWasmAccountInvariant = async () => {}
  runtime.updateSyncProgressForWallet = () => {}
  runtime.setBalanceFor = (_walletId, _accountId, balance) => {
    events.push('balance')
    accountData.balances.set('mainnet_wallet_account', balance)
  }
  runtime.broadcastSyncProgress = () => {}
  return { runtime, walletState, accountData, oldBalance, events }
}

test('a mined Bonsai credit survives a history outage until discovery reconciles all receivers', async () => {
  const fixture = createRuntime()
  const { runtime, walletState, accountData } = fixture
  const account = walletState.getAccount('wallet', 'account')
  account.addresses = { bonsai: 'default' }
  const { core, snapshot } = withSummary(fixture)
  const confirmed = { totalBalance: '12', spendableBalance: '12', pendingBalance: '0' }
  const credit = { totalBalance: '17', spendableBalance: '12', pendingBalance: '5' }
  const receiver = { index: 0, address: 'default', balance: confirmed, history: [] }
  const page = { height: 100, blockHash: 'block', receivers: [receiver] }
  Object.assign(core, {
    accountId: 7,
    hasAccount: () => true,
    getWalletSummary: async () => snapshot,
    getBonsaiStatus: async () => 'ready',
    getBonsaiAccountPage: async () => page,
    getBonsaiBalance: async () => confirmed,
    persistDb: async () => {}
  })
  runtime.broadcastBalanceUpdate = () => {}
  runtime.prepareBonsaiSession = async () => ({
    walletId: 'wallet',
    network: 'mainnet',
    account,
    core,
    canApply: () => true
  })
  const refreshBalance = () => runtime.refreshBonsaiBalance('wallet', new AbortController().signal)
  const refresh = async () => (await refreshBalance())?.()
  const balance = () => accountData.getBalance('mainnet', 'wallet', 'account')
  await refreshBalance()
  assert.equal(balance().confirmed.bonsai, '0.00000012')
  core.getBonsaiAccountPage = async () => {
    throw new Error('History unavailable')
  }
  await refresh()
  assert.equal(balance().bonsai, '0.00000012')
  core.getBonsaiBalance = async () => credit
  await assert.rejects(refresh(), /History unavailable/)
  assert.equal(balance().pending.bonsai, '0.00000005')
  const settled = { ...credit, spendableBalance: '17', pendingBalance: '0' }
  core.getBonsaiBalance = async () => settled
  await assert.rejects(refresh(), /History unavailable/)
  assert.equal(balance().confirmed.bonsai, '0.00000017')
  assert.equal(balance().pending.bonsai, '0')
  core.getBonsaiBalance = async () => {
    throw new Error('RPC timeout')
  }
  core.getBonsaiAccountPage = async () => ({
    ...page,
    receivers: [
      { ...receiver, balance: credit },
      { ...receiver, index: 1, address: 'second' }
    ]
  })
  await refreshBalance()
  assert.equal(balance().bonsai, '0.00000029')
  core.getBonsaiBalance = async () => settled
  core.getBonsaiAccountPage = async () => {
    throw new Error('History unavailable')
  }
  await assert.rejects(refresh(), /History unavailable/)
  assert.equal(balance().bonsai, '0.00000029')
})

test('NU8 send waits for the observed tip and rejects a stale scope before execution', async () => {
  let rpcUrl = 'https://primary.invalid'
  let currentHeight = 89
  const { runtime, accountData, walletState } = createRuntime({
    getNetworkConfig: () => ({ rpcUrl })
  })
  accountData.getWalletSyncState = () => ({ currentHeight })
  const prepare = catchUp => runtime.prepareNu8Send('wallet', 'account', catchUp, () => true)
  const incomplete = await prepare(async () => 'completed')
  assert.throws(incomplete, ZcashSyncRequiredError)
  const check = await prepare(async target => {
    assert.equal(target, 100)
    currentHeight = target
    return 'completed'
  })
  check()
  rpcUrl = 'https://secondary.invalid'
  assert.throws(check, ZcashSyncRequiredError)
  const verify = await prepare(assert.fail)
  walletState.currentAccountId = 'other'
  assert.throws(verify, ZcashSyncRequiredError)
})

test('NU8 quotes retry a PQ probe directly but require scan progress for unknown activation', async () => {
  const activationError = new Error(
    'An generic error occurred: Unable to confirm NU8 activation on the synced chain.'
  )
  const inactive = new Error('NU8 is not active on the synced chain.')
  for (const scenario of [
    { name: 'mainnet with fallback', expected: 'quote' },
    {
      name: 'PQ probe failed',
      firstError: new Error('The selected Lightwalletd cannot serve Bonsai queries.'),
      expected: 'quote',
      syncs: 0
    },
    { name: 'no scan progress', noProgress: true, expected: activationError },
    { name: 'still unknown after sync', retryError: activationError, expected: activationError },
    { name: 'activation boundary', retryError: inactive, expected: inactive },
    { name: 'already inactive', firstError: inactive, expected: inactive, syncs: 0 },
    { name: 'testnet single RPC', network: 'testnet', expected: 'quote' },
    { name: 'account changes', changed: true, expected: activationError }
  ]) {
    const network = scenario.network ?? 'mainnet'
    const { runtime, walletState, accountData } = createRuntime({
      network,
      getNetworkConfig: () => ({
        rpcUrl: 'https://primary.invalid',
        lightwalletdFallbackUrls: network === 'testnet' ? [] : ['https://secondary.invalid']
      })
    })
    runtime.setSessionPassword('test password')
    let currentHeight = 99
    accountData.getWalletSyncState = () => ({ currentHeight })
    let attempts = 0
    let syncs = 0
    const result = runtime.runPaymentQuoteWithCatchUp(
      async assertScope => {
        if (++attempts === 1) throw scenario.firstError ?? activationError
        assertScope()
        if (scenario.retryError) throw scenario.retryError
        return 'quote'
      },
      async (...scope) => {
        syncs++
        assert.deepEqual(scope, [network, 'wallet', 'account', 100], scenario.name)
        if (!scenario.noProgress) currentHeight++
        if (scenario.changed) walletState.currentAccountId = 'other'
        return 'completed'
      }
    )
    if (scenario.expected instanceof Error) {
      await assert.rejects(result, error => error === scenario.expected, scenario.name)
    } else {
      assert.equal(await result, scenario.expected, scenario.name)
    }
    assert.equal(syncs, scenario.syncs ?? 1, scenario.name)
    assert.equal(
      attempts,
      scenario.expected === 'quote' || scenario.retryError ? 2 : 1,
      scenario.name
    )
  }
})

function withSummary(fixture) {
  const started = deferred()
  const release = deferred()
  let restored = false
  const core = {
    hasAccount: () => restored,
    async restoreFromDB(index) {
      assert.equal(index, 0)
      fixture.events.push('restore')
      restored = true
      return true
    },
    async getWalletSummary() {
      fixture.events.push('summary')
      started.resolve()
      return release.promise
    },
    async getAccountHdIndex() {
      return 0
    }
  }
  fixture.runtime.walletCores.set('wallet', core)
  const snapshot = {
    fully_scanned_height: 99,
    chain_tip_height: 100,
    account_balances: [
      [
        7,
        {
          sapling_balance: 0n,
          orchard_balance: 0n,
          ironwood_balance: 0n,
          unshielded_balance: 200_000n,
          unshielded_total_balance: 200_000n,
          unshielded_pending_balance: 0n,
          unshielded_shieldable_balance: 200_000n,
          spendable_balance: 0n,
          pending_balance: 0n,
          total_balance: 200_000n
        }
      ]
    ]
  }
  return {
    core,
    snapshot,
    started: started.promise,
    release: () => release.resolve(snapshot)
  }
}

function createAccountCore(client) {
  const source = readFileSync(
    new URL('../../../src/core/zcash/wallet-core.ts', import.meta.url),
    'utf8'
  )
  const { outputText } = typescript.transpileModule(source, {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022
    }
  })
  const module = { exports: {} }
  const dependencies = {
    '../worker/client': { getWorkerClient: () => client },
    '@/lib/logger': { logger: { log() {}, warn() {} } },
    '@/lib/big': { safeBig }
  }
  new Function('require', 'module', 'exports', outputText)(
    specifier => dependencies[specifier] ?? {},
    module,
    module.exports
  )
  return new module.exports.ZcashWalletCore({ walletId: 'wallet', network: 'mainnet' })
}

test('registering all Zcash accounts preserves the selected account for transfer estimates', async () => {
  for (const credentialKind of ['seed', 'hardware', 'session']) {
    const fixture = createRuntime()
    fixture.walletState.wallets[0].accounts.push({ id: 'second', derivationIndex: 1 })
    const requests = []
    const core = createAccountCore({
      getAccountIds: async () => [7, 12],
      getAccountHdIndex: async id => (id === 7 ? 0 : 1),
      getInitStatus: () => ({ isInitialized: true }),
      getFeeQuote: async accountId => ({ accountId }),
      markAccountReady() {},
      async estimateMaxTransfer(request) {
        requests.push(request)
        return { maxAmountZats: '275000', feeZats: '15000' }
      },
      async estimateTransferFee(request) {
        requests.push(request)
        return { feeZats: '15000', marginalFeeZats: '5000' }
      }
    })
    core.ensureInitialized = async () => {}
    fixture.runtime.walletCores.set('wallet', core)
    fixture.walletState.setCurrentAccount = (walletId, accountId) => {
      assert.equal(walletId, 'wallet')
      fixture.walletState.currentAccountId = accountId
    }
    fixture.runtime.getOrCreateWalletCore = () => core
    fixture.runtime.isLocked = () => false
    fixture.runtime.password = credentialKind === 'session' ? null : 'test password'
    fixture.runtime.hasSessionCredentialFor = () => credentialKind === 'session'
    fixture.runtime.loadWalletCredential = async () =>
      credentialKind === 'hardware'
        ? { kind: 'hardware' }
        : { kind: 'seed', seedPhrase: 'synthetic test phrase' }
    fixture.runtime.waitForAccountReady = async () => {}

    await fixture.runtime.ensureAllAccountsRegistered('wallet')
    const selectedCore = await fixture.runtime.getWalletCore('wallet', 'account')
    await selectedCore.estimateMaxTransfer('synthetic recipient', undefined, 5000, 'transparent')
    await selectedCore.estimateTransferFee(
      'synthetic recipient',
      '0.00275',
      undefined,
      5000,
      'transparent'
    )

    assert.equal(selectedCore.accountIndex, 0, credentialKind)
    assert.deepEqual(
      requests.map(request => request.accountId),
      [7, 7],
      credentialKind
    )
    fixture.runtime.activeSyncWalletIds.add('wallet')
    core.client.getAccountIds = core.client.getAccountHdIndex = async () => {
      throw new Error('SYNC_BUSY')
    }
    assert.equal(fixture.runtime.canSwitchDuringSync('wallet', 'second'), true)
    await fixture.runtime.switchAccountAuthoritatively('wallet', 'second')
    assert.equal(fixture.runtime.getReadyAccountCore('wallet', 'account'), null)
    const switched = fixture.runtime.getReadyAccountCore('wallet', 'second')
    assert.equal(switched.accountIndex, 1)
    assert.equal((await switched.getFeeQuote()).accountId, 12)
    await fixture.runtime.switchAccountAuthoritatively('wallet', 'account')
    assert.equal((await selectedCore.getFeeQuote()).accountId, 7)
    const second = fixture.walletState.wallets[0].accounts[1]
    second.networkSelections = { mainnet: ['evm'] }
    assert.equal(fixture.runtime.canSwitchDuringSync('wallet', 'second'), false)
    delete second.networkSelections
    second.derivationIndex = 2
    assert.equal(fixture.runtime.canSwitchDuringSync('wallet', 'second'), false)
  }
})

test('cancelled chain-height reads abort transport, drain the summary and preserve cached state', async () => {
  const started = deferred()
  const summary = deferred()
  let abortedTransport = false
  const fixture = createRuntime({
    lightwalletd: (config, { signal }) =>
      lightwalletd(config, {
        signal,
        fetcher: async (_input, init) => {
          started.resolve()
          return new Promise((_resolve, reject) => {
            init.signal.addEventListener(
              'abort',
              () => {
                abortedTransport = true
                reject(new DOMException('Aborted', 'AbortError'))
              },
              { once: true }
            )
          })
        }
      })
  })
  const cached = { latestHeight: 90, summary: { fully_scanned_height: 89 } }
  fixture.runtime.walletSummaryCache.set('wallet', cached)
  const controller = new AbortController()
  const read = fixture.runtime.readSyncProgressFromWasm(
    'wallet',
    { getWalletSummary: () => summary.promise },
    { signal: controller.signal }
  )
  const rejected = assert.rejects(read, { name: 'AbortError' })
  await started.promise
  controller.abort()
  assert.equal(abortedTransport, true)
  assert.equal(
    await Promise.race([
      read.then(
        () => 'done',
        () => 'done'
      ),
      new Promise(resolve => setImmediate(() => resolve('draining')))
    ]),
    'draining'
  )
  summary.resolve({ fully_scanned_height: 100 })
  await rejected
  assert.strictEqual(fixture.runtime.walletSummaryCache.get('wallet'), cached)

  const fresh = createRuntime()
  const localSummary = { fully_scanned_height: 99 }
  const result = await fresh.runtime.readSyncProgressFromWasm('wallet', {
    getWalletSummary: async () => localSummary
  })
  assert.equal(result.chainTip, 100)
  assert.strictEqual(result.summary, localSummary)
})

test('sync preflight reports a failed network tip even when the wallet was caught up', async () => {
  const networkError = new Error('RPC returned HTTP 503')
  const { runtime } = createRuntime({
    lightwalletd: () => ({ getLatestBlockHeight: async () => Promise.reject(networkError) })
  })
  const core = {
    getWalletSummary: async () => ({ fully_scanned_height: 100, chain_tip_height: 100 })
  }

  const result = await runtime.readSyncProgressFromWasm('wallet', core, { forSyncDecision: true })

  assert.equal(result.chainTip, 100)
  assert.equal(result.networkTipError?.cause, networkError)
  assert.equal(isRpcEndpointError(result.networkTipError), true)
})

test('manual resync publishes only the selected wallet reset after its snapshot is durable', async () => {
  const clearedHistoryJobs = []
  const removedJobs = []
  const aborts = []
  const { runtime, walletState, accountData, oldBalance } = createRuntime({
    signalSyncAbort: async walletId => aborts.push(walletId),
    clearWalletHistoryJobs: async (...scope) => {
      assert.deepEqual(saved, [{ key: 'mainnet_wallet', commitResync: true }])
      clearedHistoryJobs.push(scope)
    },
    syncJobStore: {
      async remove(...scope) {
        removedJobs.push(scope)
      }
    }
  })
  const account = walletState.wallets[0].accounts[0]
  account.birthdayHeight = 3000000
  walletState.updateAccountInWallets = (_walletId, _accountId, patch) =>
    Object.assign(account, patch)
  const saved = []
  const started = []
  let canSave = false
  runtime.setSessionPassword('test password')
  runtime.loadWalletCredential = async () => ({ kind: 'software' })
  runtime.clearRuntimeCaches = () => {}
  runtime.createWasmAccount = async () => {}
  runtime.getOrCreateWalletCore = () => ({
    clearSession() {},
    async reloadRuntime() {},
    restoreFromDB: async () => true,
    async persistDb(key, options) {
      if (!canSave) throw new Error('storage full')
      saved.push({ key, ...options })
    }
  })
  runtime.bindCredentialToCore = () => {}
  runtime.clearPersistedScanHeight = () => {}
  runtime.broadcastBalanceUpdate = () => {}
  runtime.startSyncFor = walletId => started.push(walletId)
  const resync = () => runtime.resyncZcashWallet('wallet', 'account', 2900000)
  accountData.getWalletSyncState = () => ({ isSyncing: true, syncProgress: 42 })
  runtime.onSyncAbortRequested = walletId => {
    assert.equal(runtime.activeSyncWalletIds.delete(walletId), true)
  }
  walletState.currentWalletId = 'other'
  await assert.rejects(resync(), /Switch to this wallet/)
  walletState.currentWalletId = 'wallet'
  await assert.rejects(resync(), /storage full/)
  assert.deepEqual(aborts, [])
  assert.equal(account.birthdayHeight, 3000000)
  assert.equal(accountData.balances.get('mainnet_wallet_account'), oldBalance)
  assert.deepEqual(removedJobs, [])
  assert.deepEqual(clearedHistoryJobs, [])
  assert.deepEqual(started, [])
  canSave = true
  runtime.activeSyncWalletIds.add('wallet')
  await resync()
  assert.deepEqual(aborts, ['wallet'])
  assert.equal(account.birthdayHeight, 2900000)
  assert.deepEqual(saved, [{ key: 'mainnet_wallet', commitResync: true }])
  assert.deepEqual(removedJobs, [['wallet', 'mainnet']])
  assert.deepEqual(clearedHistoryJobs, [['wallet', 'mainnet']])
  assert.deepEqual(started, ['wallet'])
})

test('history recovery closes its Worker session without committing on cancellation', async () => {
  const scanning = deferred()
  const scanResult = deferred()
  const cancellation = new AbortController()
  const checkpoints = []
  const abortedWallets = []
  let ended = false
  const client = {
    async recoveryCheckpoint(stage) {
      checkpoints.push(stage)
      return true
    },
    async beginSyncSession() {},
    async endSyncSession() {
      ended = true
    },
    async extendAccountHistoryBatch() {
      scanning.resolve()
      return scanResult.promise
    }
  }
  const { runtime } = createRuntime({
    getWorkerClient: () => client,
    hasWalletDb: async () => true,
    getWalletPersistenceQuarantine: async () => null,
    signalSyncAbort: async walletId => abortedWallets.push(walletId)
  })
  runtime.setSessionPassword('test password')
  runtime.getOrCreateWalletCore = () => ({ async ensureInitialized() {} })
  const startHeight = getFullZcashRecoveryBirthdayHeight('mainnet')
  const recovery = runtime.extendAccountHistoryBatch(
    'wallet',
    'account',
    { startHeight, endExclusive: startHeight + 1 },
    startHeight,
    async () => {},
    cancellation.signal
  )
  await Promise.race([scanning.promise, recovery])
  cancellation.abort()
  scanResult.resolve('applied')
  await assert.rejects(recovery, { name: 'AbortError' })
  assert.deepEqual(checkpoints, ['prepare'])
  assert.deepEqual(abortedWallets, ['wallet'])
  assert.equal(ended, true)
})

test('startup returns before WASM init and refreshes after account cache hydration', async () => {
  const fixture = createRuntime()
  fixture.walletState.setCurrentNetwork = () =>
    assert.fail('Startup must not rewrite the current network')
  const initialized = deferred()
  const core = { initialize: () => initialized.promise }
  fixture.runtime.getOrCreateWalletCore = () => core
  fixture.runtime.refreshCachedBalancesAfterReady = async () => {
    fixture.events.push('refresh')
  }

  await fixture.runtime.initialize()
  assert.deepEqual(fixture.events, [])

  initialized.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(fixture.events, ['rehydrate', 'refresh'])
})

test('startup init completion after a lock does not start a cached refresh', async () => {
  const fixture = createRuntime()
  const initialized = deferred()
  fixture.runtime.getOrCreateWalletCore = () => ({ initialize: () => initialized.promise })
  fixture.runtime.refreshCachedBalancesAfterReady = async () => {
    fixture.events.push('refresh')
  }

  await fixture.runtime.initialize()
  fixture.runtime.setSessionPassword(null)
  initialized.resolve()
  await new Promise(resolve => setImmediate(resolve))

  assert.deepEqual(fixture.events, ['rehydrate'])
})

test('unlock reloads a retained wallet core using its persisted snapshot key', async () => {
  const fixture = createRuntime()
  let initializedKey
  const core = {
    accountIndex: 0,
    hasAccount: () => false,
    async ensureInitialized(dbKey) {
      initializedKey = dbKey
    },
    async restoreFromDB() {
      assert.equal(initializedKey, 'mainnet_wallet')
      return true
    },
    async getAddresses() {
      return {}
    }
  }
  fixture.runtime.walletCores.set('wallet', core)
  fixture.runtime.inspectWalletCredential = async () => ({
    status: 'valid',
    credential: { kind: 'seed', seedPhrase: 'synthetic test phrase' }
  })
  fixture.runtime.cancelActiveRestore = () => {}
  fixture.runtime.bindCredentialToCore = () => {}
  fixture.runtime.refreshCachedBalancesAfterReady = async () => {}
  fixture.runtime.requestSync = () => {}

  assert.equal((await fixture.runtime.unlock('test password')).success, true)
  await fixture.runtime.activeRestorePromise
  assert.equal(initializedKey, 'mainnet_wallet')
})

test('local persisted summary refreshes a cached balance without a network summary read', async context => {
  const lightwalletd = context.mock.fn()
  const fixture = createRuntime({ lightwalletd })
  const summary = withSummary(fixture)

  const refresh = fixture.runtime.refreshCachedBalancesAfterReady('wallet', 'account', summary.core)
  await summary.started
  summary.release()
  await refresh

  assert.deepEqual(fixture.events, ['restore', 'summary', 'balance'])
  assert.equal(lightwalletd.mock.callCount(), 0)
  assert.notStrictEqual(
    fixture.accountData.balances.get('mainnet_wallet_account'),
    fixture.oldBalance
  )
  assert.equal(fixture.accountData.balances.get('mainnet_wallet_account').transparent, '0.002')
  assert.equal(fixture.accountData.balances.get('mainnet_wallet_account').available, '0.00000000')
})

test('a stale summary cannot overwrite a balance after a runtime or selection change', async () => {
  for (const transition of [
    'sync',
    'preflight',
    'reload',
    'lock',
    'wallet-switch',
    'account-switch',
    'network-disabled'
  ]) {
    const fixture = createRuntime()
    const summary = withSummary(fixture)
    const refresh = fixture.runtime.refreshCachedBalancesAfterReady(
      'wallet',
      'account',
      summary.core
    )
    await summary.started

    const newerBalance = { total: '0.003', available: '0.003' }
    fixture.accountData.balances.set('mainnet_wallet_account', newerBalance)
    if (transition === 'lock') {
      fixture.runtime.setSessionPassword(null)
    } else if (transition === 'wallet-switch') {
      fixture.walletState.currentWalletId = 'other-wallet'
    } else if (transition === 'account-switch') {
      fixture.walletState.currentAccountId = 'other-account'
    } else if (transition === 'network-disabled') {
      fixture.walletState.wallets[0].accounts[0].networkSelections = { mainnet: ['evm'] }
    } else if (transition === 'preflight') {
      fixture.runtime.notifySyncStarting('wallet')
    } else {
      fixture.runtime.advanceWalletRuntimeGeneration('wallet')
    }
    summary.release()
    await refresh

    assert.strictEqual(fixture.accountData.balances.get('mainnet_wallet_account'), newerBalance)
  }
})

test('an unavailable local summary keeps the persisted balance', async () => {
  const fixture = createRuntime()
  const core = {
    hasAccount: () => true,
    async getWalletSummary() {
      throw new Error('Summary unavailable')
    }
  }
  fixture.runtime.walletCores.set('wallet', core)

  await fixture.runtime.refreshCachedBalancesAfterReady('wallet', 'account', core)

  assert.strictEqual(fixture.accountData.balances.get('mainnet_wallet_account'), fixture.oldBalance)
  assert.deepEqual(fixture.events, [])
})

test('another wallet preflight does not cancel this wallet readiness refresh', async () => {
  const fixture = createRuntime()
  const summary = withSummary(fixture)
  fixture.runtime.notifySyncStarting('wallet')
  const refresh = fixture.runtime.refreshCachedBalancesAfterReady(
    'wallet',
    'account',
    summary.core,
    true
  )
  await summary.started
  fixture.runtime.notifySyncStarting('other-wallet')
  summary.release()
  await refresh

  assert.equal(fixture.accountData.balances.get('mainnet_wallet_account').transparent, '0.002')
})

test('Max above cached confirmed funds refreshes the local balance before returning', async context => {
  const lightwalletd = context.mock.fn()
  const fixture = createRuntime({ lightwalletd })
  const summary = withSummary(fixture)
  fixture.runtime.getWalletCore = async () => summary.core
  summary.core.estimateMaxTransfer = async () => ({
    maxAmountZats: '190000',
    feeZats: '10000'
  })

  const estimate = fixture.runtime.estimateMaxTransferFor(
    'wallet',
    'account',
    'u1recipient',
    undefined,
    10_000,
    'transparent'
  )
  await summary.started
  summary.release()
  assert.deepEqual(await estimate, { maxAmountZats: '190000', feeZats: '10000' })
  assert.equal(lightwalletd.mock.callCount(), 0)
  assert.equal(
    fixture.accountData.balances.get('mainnet_wallet_account').confirmed.transparent,
    '0.002'
  )
})

test('Max cannot start a balance refresh after its runtime scope changed during estimation', async () => {
  for (const change of ['runtime', 'session', 'network', 'account']) {
    const fixture = createRuntime()
    const summary = withSummary(fixture)
    const estimated = deferred()
    summary.core.estimateMaxTransfer = () => estimated.promise
    fixture.runtime.getWalletCore = async () => summary.core

    const max = fixture.runtime.estimateMaxTransferFor(
      'wallet',
      'account',
      'u1recipient',
      undefined,
      10_000,
      'transparent'
    )
    await new Promise(resolve => setImmediate(resolve))
    if (change === 'runtime') fixture.runtime.advanceWalletRuntimeGeneration('wallet')
    if (change === 'session') fixture.runtime.setSessionPassword(null)
    if (change === 'network') fixture.runtime.network = 'testnet'
    if (change === 'account') fixture.walletState.currentAccountId = 'other-account'
    estimated.resolve({ maxAmountZats: '190000', feeZats: '10000' })

    assert.deepEqual(await max, { maxAmountZats: '190000', feeZats: '10000' })
    assert.strictEqual(
      fixture.accountData.balances.get('mainnet_wallet_account'),
      fixture.oldBalance
    )
    assert.equal(fixture.events.includes('summary'), false)
  }
})
