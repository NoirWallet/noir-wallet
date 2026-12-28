import assert from 'node:assert/strict'
import { test } from 'node:test'

const storage = { get: async () => ({}), set: async () => {}, remove: async () => {} }
globalThis.location = new URL('chrome-extension://test/background.js')
globalThis.chrome = {
  runtime: { id: 'test', getURL: path => path },
  storage: { local: storage, session: storage, onChanged: { addListener() {} } }
}
globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash']
globalThis.__MULTICHAIN_CONFORMANCE_RPC_ENABLED__ = false

const { backgroundState, runtimeNetworkReady } =
  await import('../../../../src/background/bootstrap/runtime-state.ts')
const { chainRuntimes, initializeChainMonitors, reloadChainRuntimes } =
  await import('../../../../src/background/bootstrap/chain-runtime.ts')
const { assertNoSignedTransfersForNetworkSwitch } =
  await import('../../../../src/background/bootstrap/network-mode.ts')
const { BackgroundBitcoinTransactionMonitor } =
  await import('../../../../src/background/chains/bitcoin/bitcoin-transaction-monitor.ts')
const { DEFAULT_CHAIN_ENDPOINT_SETTINGS: settings } =
  await import('../../../../src/core/chains/chain-endpoint-settings.ts')
const { resolveEvmNetworkCatalog, resolveActiveEvmNetworkConfig } =
  await import('../../../../src/core/chains/evm-runtime-config.ts')

test('reload starts Bitcoin and EVM recovery even when new transfers are disabled', async ({
  mock
}) => {
  const network = await runtimeNetworkReady
  const initBitcoin = mock.method(
    BackgroundBitcoinTransactionMonitor.prototype,
    'init',
    async () => {}
  )
  await reloadChainRuntimes(
    {
      settings,
      catalog: resolveEvmNetworkCatalog(network, settings),
      activeEvm: resolveActiveEvmNetworkConfig(network, settings),
      bitcoinRpcUrl: undefined,
      userAssets: [],
      updateSettings: async () => settings
    },
    false
  )
  const { evmTransactionMonitor, bitcoinTransactionMonitor } = backgroundState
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

test('signed Bitcoin work blocks network switching even when Bitcoin transfers are disabled', async ({
  mock
}) => {
  mock.method(chainRuntimes.bitcoin.pending.store, 'list', async () => [{ phase: 'signed' }])
  await assert.rejects(assertNoSignedTransfersForNetworkSwitch(), /signed Bitcoin transaction/)
})
