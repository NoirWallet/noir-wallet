import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installWebLocksStub } from '../../../helpers/web-locks.mjs'

if (!navigator.locks) test.after(installWebLocksStub())
const storage = { get: async () => ({}), set: async () => {}, remove: async () => {} }
globalThis.location = new URL('chrome-extension://test/background.js')
globalThis.chrome = {
  runtime: { id: 'test', getURL: path => path },
  storage: { local: storage, session: storage, onChanged: { addListener() {} } }
}
globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash']
globalThis.__MULTICHAIN_CONFORMANCE_RPC_ENABLED__ = false

const { runtimeNetworkReady } =
  await import('../../../../src/background/bootstrap/runtime-state.ts')
const { chainRuntimes, initializeChainMonitors, reloadChainRuntimes } =
  await import('../../../../src/background/bootstrap/chain-runtime.ts')
const { assertNoSignedTransfersForNetworkSwitch } =
  await import('../../../../src/background/bootstrap/network-mode.ts')
const { BackgroundBitcoinTransactionMonitor } =
  await import('../../../../src/background/chains/bitcoin/bitcoin-transaction-monitor.ts')
const { IndexedDbStorageV2Repository } =
  await import('../../../../src/infrastructure/persistence/repositories/index.ts')
const { SolanaTransferOrchestrator } =
  await import('../../../../src/services/chains/solana/solana-transfer-orchestrator.ts')
const { NearTransferOrchestrator } =
  await import('../../../../src/services/chains/near/near-transfer-orchestrator.ts')
const { DEFAULT_CHAIN_ENDPOINT_SETTINGS: settings } =
  await import('../../../../src/core/chains/chain-endpoint-settings.ts')

test('reload starts Bitcoin and EVM recovery even when new transfers are disabled', async ({
  mock
}) => {
  await runtimeNetworkReady
  const initBitcoin = mock.method(
    BackgroundBitcoinTransactionMonitor.prototype,
    'init',
    async () => {}
  )
  await reloadChainRuntimes(
    {
      settings,
      userAssets: [],
      updateSettings: async () => settings
    },
    false
  )
  const evmTransactionMonitor = chainRuntimes.evm.monitor.current()
  const bitcoinTransactionMonitor = chainRuntimes.bitcoin.monitor.current()
  const initEvm = mock.method(evmTransactionMonitor, 'init', async () => {})
  await Promise.all(initializeChainMonitors('reload'))
  assert.equal(initBitcoin.mock.callCount(), 1)
  assert.equal(initBitcoin.mock.calls[0].this, bitcoinTransactionMonitor)
  assert.equal(initEvm.mock.callCount(), 1)
  const responses = []
  chainRuntimes.bitcoin.handlers.PREPARE_BITCOIN_TRANSFER({}, {}, response =>
    responses.push(response)
  )
  assert.equal(responses[0].error.code, 'unavailable')
})

test('disabled native chains recover signed work once without enabling new transfers', async context => {
  const { mock } = context
  await runtimeNetworkReady
  mock.method(IndexedDbStorageV2Repository.prototype, 'getActivePointer', async () => null)
  const scheduled = []
  globalThis.chrome.alarms = { create: async alarm => scheduled.push(alarm) }
  context.after(() => {
    delete globalThis.chrome.alarms
  })
  for (const [runtime, orchestrator, prepare] of [
    [chainRuntimes.solana, SolanaTransferOrchestrator, 'PREPARE_SOLANA_TRANSFER'],
    [chainRuntimes.near, NearTransferOrchestrator, 'PREPARE_NEAR_TRANSFER']
  ]) {
    const recover = mock.method(orchestrator.prototype, 'resumePendingBroadcasts', async () => ({
      attempted: 1,
      pending: 1,
      broadcast: 0,
      errors: 0
    }))
    const bind = runtime.mount({ settings })
    assert.equal(bind(), undefined)
    assert.equal(runtime.controller(), null)
    const response = await new Promise(resolve => runtime.handlers[prepare]({}, {}, resolve))
    assert.equal(response.error.code, 'unavailable')
    const monitor = runtime.monitor.current()
    const [startup, alarm] = await Promise.all([monitor.init(), monitor.handleAlarm()])
    assert.deepEqual(startup, { checked: 1, applied: 0, unchanged: 1, errors: 0 })
    assert.deepEqual(alarm, startup)
    assert.equal(recover.mock.callCount(), 1)
    assert.deepEqual(scheduled.splice(0), [runtime.monitor.alarm])
  }
})

test('a failed monitor schedules recovery without blocking other chains or reviving replaced monitors', async context => {
  const scheduled = []
  globalThis.chrome.alarms = {
    create: async alarm => scheduled.push(alarm),
    clear: async () => true
  }
  context.after(() => {
    delete globalThis.chrome.alarms
  })
  const { solana, near } = chainRuntimes
  const failure = new Error('Unavailable storage')
  let current = {
    init: async () => {
      throw failure
    }
  }
  context.mock.method(solana.monitor, 'current', () => current)
  const reported = context.mock.method(solana.monitor, 'onError', () => {})
  const recover = context.mock.fn(async () => {})
  context.mock.method(near.monitor, 'current', () => ({ init: recover }))
  await Promise.all(initializeChainMonitors('startup'))
  assert.equal(reported.mock.calls[0].arguments[0], failure)
  assert.equal(recover.mock.callCount(), 1)
  assert.deepEqual(scheduled, [solana.monitor.alarm])
  current = {
    init: async () => {
      current = null
      throw failure
    }
  }
  await Promise.all(initializeChainMonitors('startup'))
  assert.deepEqual(scheduled, [solana.monitor.alarm])
})

test('signed Bitcoin work blocks network switching even when Bitcoin transfers are disabled', async ({
  mock
}) => {
  mock.method(chainRuntimes.bitcoin.pending.store, 'list', async () => [{ phase: 'signed' }])
  await assert.rejects(assertNoSignedTransfersForNetworkSwitch(), /signed Bitcoin transaction/)
})
