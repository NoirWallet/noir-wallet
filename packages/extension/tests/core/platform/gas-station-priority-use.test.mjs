import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gasStationNetworkScope } from '../../../src/store/gas-station-store.ts'
import { SETTINGS_STORAGE_KEY } from '../../../src/infrastructure/persistence/wallet-settings-storage.ts'

// A persisted account-level preference must not disappear when balances become network-shared.
test('Gas Station priority use migrates legacy account and wallet scopes to the network', async () => {
  const originalChrome = globalThis.chrome
  const originalLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
  const data = new Map([
    [
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        state: {
          gasStationPriorityUseScopes: {
            [JSON.stringify(['mainnet', 'wallet-1', 'account-1'])]: true,
            [JSON.stringify(['mainnet', 'wallet-2'])]: true,
            [JSON.stringify(['testnet', 'wallet-3', 'account-1'])]: false,
            '["unknown","wallet"]': true,
            'not-json': true
          }
        },
        version: 0
      })
    ]
  ])
  const storage = {
    get: async key => ({ [key]: data.get(key) }),
    set: async entries => {
      for (const [key, value] of Object.entries(entries)) data.set(key, value)
    },
    remove: async key => data.delete(key)
  }
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: { request: async (_name, operation) => operation() }
  })
  globalThis.chrome = {
    storage: {
      local: storage,
      session: storage,
      onChanged: { addListener: () => {}, removeListener: () => {} }
    }
  }
  try {
    const { useSettingsStore } = await import('../../../src/store/settings-store.ts')
    await useSettingsStore.persist.rehydrate()
    const network = gasStationNetworkScope('mainnet')
    assert.deepEqual(useSettingsStore.getState().gasStationPriorityUseScopes, { [network]: true })
    useSettingsStore.getState().setGasStationPriorityUse(network, false)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(useSettingsStore.getState().gasStationPriorityUseScopes, {})
    const persisted = JSON.parse(data.get(SETTINGS_STORAGE_KEY))
    assert.deepEqual(persisted.state.gasStationPriorityUseScopes, {})
  } finally {
    globalThis.chrome = originalChrome
    if (originalLocks === undefined) delete globalThis.navigator.locks
    else Object.defineProperty(globalThis.navigator, 'locks', originalLocks)
  }
})
