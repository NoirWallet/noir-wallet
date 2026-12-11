import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { createProtocolAssetCatalog } from '../../../src/background/price/protocol-asset-catalog.ts'

const describe = it.describe

const token = {
  assetId: 'nep141:wrap.test',
  blockchain: 'near',
  decimals: 24,
  price: 1,
  priceUpdatedAt: '2026-01-01T00:00:00.000Z',
  symbol: 'wNEAR'
}

describe('protocol asset catalog', () => {
  it('retries the same catalog after a failed runtime reload', async () => {
    const tokens = [token]
    let reloads = 0
    const catalog = createProtocolAssetCatalog({
      areSolanaOperationsEnabled: () => true,
      areNearOperationsEnabled: () => false,
      bitcoinFeatureRuntimePolicy: { newOperationsEnabled: false },
      evmFeatureRuntimePolicy: { newOperationsEnabled: false },
      multichainRuntime: {
        scheduleReload: async () => {
          reloads += 1
          if (reloads === 1) throw new Error('reload failed')
        },
        userEvmAssetRecords: []
      },
      balanceStore: {
        readCachedActive: async () => null,
        refreshActive: async () => {}
      },
      refreshAssetPrices: async () => {},
      readCachedTokens: () => tokens,
      loadTokens: async () => {}
    })

    await assert.rejects(catalog.refreshIntentsProtocolAssets(), /reload failed/)
    assert.equal(catalog.readSnapshot().key, '')
    await catalog.refreshIntentsProtocolAssets()
    assert.equal(reloads, 2)
    assert.notEqual(catalog.readSnapshot().key, '')
  })
})
