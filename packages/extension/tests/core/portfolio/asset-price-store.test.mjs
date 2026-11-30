import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  AssetPriceStore,
  resolveAssetPriceSnapshot
} from '../../../src/background/asset-price-store.ts'
import {
  ASSET_PRICE_EXPIRES_MS,
  ASSET_PRICE_SOURCE,
  MAXIMUM_ASSET_PRICE_ITEMS,
  catalogPriceAssetId,
  findAssetPrice,
  isFreshWalletAssetPrice
} from '../../../src/core/prices/asset-price.ts'
import {
  ChromeAssetPriceCacheScope,
  getAssetPriceCacheStorageKey
} from '../../../src/infrastructure/prices/chrome-asset-price-cache-scope.ts'
import { clearUserAssetPriceCaches } from '../../../src/infrastructure/prices/chrome-user-asset-price-cache-reset.ts'
import { AssetPriceClient } from '../../../src/popup/services/asset-price-client.ts'

const NOW = Date.parse('2026-11-26T00:00:00Z')
const BASE_ETH = 'eip155:8453/slip44:60'
const ETH = 'eip155:1/slip44:60'

function market(priceUsd, sourceUpdatedAt = NOW) {
  return {
    source: ASSET_PRICE_SOURCE,
    status: 'ready',
    fetchedAt: sourceUpdatedAt,
    quotes: [
      {
        assetId: ETH,
        source: 'near-intents-1click',
        priceUsd,
        sourceUpdatedAt,
        fetchedAt: sourceUpdatedAt,
        freshness: 'fresh'
      }
    ],
    missingAssetIds: []
  }
}

test('resolves one valuation per asset without conflating concurrent catalog listings by symbol', () => {
  const catalog = (assetId, priceUsd, provider, ageMs = 0) => ({
    assetId,
    priceUsd,
    provider,
    updatedAt: new Date(NOW - ageMs).toISOString()
  })
  const protocolOnly = catalogPriceAssetId('rhea', 'foreign-eth')
  const observations = [
    catalog(ETH, '200', 'confidential'),
    catalog(BASE_ETH, '160', 'rhea'),
    catalog(BASE_ETH, '158', 'confidential'),
    catalog(protocolOnly, '20', 'rhea'),
    catalog(BASE_ETH, '5', 'rhea', ASSET_PRICE_EXPIRES_MS + 1)
  ]
  const current = resolveAssetPriceSnapshot(market('190'), observations, NOW)
  expect(findAssetPrice(current, ETH)?.priceUsd).toBe('190')
  expect(findAssetPrice(current, BASE_ETH)?.priceUsd).toBe('158')
  expect(findAssetPrice(current, protocolOnly)?.priceUsd).toBe('20')
  const outdated = resolveAssetPriceSnapshot(market('190', NOW - 360_000), observations, NOW)
  expect(findAssetPrice(outdated, ETH)?.priceUsd).toBe('200')
  expect(isFreshWalletAssetPrice(findAssetPrice(outdated, ETH), NOW)).toBe(false)
  expect(
    findAssetPrice(
      resolveAssetPriceSnapshot(market('190'), [], NOW + ASSET_PRICE_EXPIRES_MS + 1),
      ETH
    )
  ).toBeNull()
})

test('bounds catalog quotes by newest observation and marks expired or omitted prices missing', () => {
  const catalog = (tokenId, timestamp) => ({
    assetId: catalogPriceAssetId('rhea', tokenId),
    priceUsd: '20',
    provider: 'rhea',
    updatedAt: new Date(timestamp).toISOString()
  })
  const expired = catalog('expired', NOW - ASSET_PRICE_EXPIRES_MS - 1)
  const stale = catalog('stale', NOW - ASSET_PRICE_EXPIRES_MS)
  const current = Array.from({ length: MAXIMUM_ASSET_PRICE_ITEMS - 1 }, (_, index) =>
    catalog(`current-${index}`, NOW)
  )
  const snapshot = resolveAssetPriceSnapshot(market('190'), [expired, stale, ...current], NOW)
  expect(snapshot.status).toBe('partial')
  expect(snapshot.quotes).toHaveLength(MAXIMUM_ASSET_PRICE_ITEMS)
  expect(findAssetPrice(snapshot, ETH)?.priceUsd).toBe('190')
  expect(findAssetPrice(snapshot, current.at(-1).assetId)?.priceUsd).toBe('20')
  expect(snapshot.missingAssetIds).toEqual([expired.assetId, stale.assetId])
})

test('hydrates a new generation while an obsolete refresh is still pending', async () => {
  let resolveOld
  let oldGeneration
  let refreshStarts = 0
  const store = new AssetPriceStore(
    'mainnet',
    isCurrent => {
      oldGeneration = isCurrent
      return {
        readCached: async () => market('180'),
        refresh: () => {
          refreshStarts += 1
          return new Promise(resolve => {
            resolveOld = resolve
          })
        }
      }
    },
    () => [],
    () => NOW
  )
  await store.readCached()
  const full = store.refresh()
  const targeted = store.refresh(ETH)
  await Promise.resolve()
  expect(refreshStarts).toBe(1)
  store.replaceSources(() => ({
    readCached: async () => market('220'),
    refresh: async () => market('220')
  }))
  expect(oldGeneration()).toBe(false)
  expect(findAssetPrice(await store.readCached(), ETH)?.priceUsd).toBe('220')
  resolveOld(market('190'))
  expect(await full).toBeNull()
  expect(await targeted).toBeNull()
  expect(findAssetPrice(await store.readCached(), ETH)?.priceUsd).toBe('220')
})

test('runs one explicit custom asset refresh if a pending full refresh leaves the price missing', async () => {
  const customAssetId = 'eip155:1/erc20:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const full = { ...market('190'), status: 'partial', missingAssetIds: [customAssetId] }
  const targeted = {
    ...market('190'),
    quotes: [...full.quotes, { ...full.quotes[0], assetId: customAssetId, priceUsd: '25' }]
  }
  const calls = []
  const store = new AssetPriceStore(
    'mainnet',
    () => ({
      readCached: async () => full,
      refresh: async assetId => {
        calls.push(assetId)
        return assetId ? targeted : full
      }
    }),
    () => [],
    () => NOW
  )
  const all = store.refresh()
  const bundled = store.refresh(ETH)
  const custom = store.refresh(customAssetId)
  expect(store.refresh(customAssetId)).toBe(custom)
  expect(findAssetPrice(await all, customAssetId)).toBeNull()
  expect(findAssetPrice(await bundled, ETH)?.priceUsd).toBe('190')
  expect(findAssetPrice(await custom, customAssetId)?.priceUsd).toBe('25')
  expect(calls).toEqual([undefined, customAssetId])
})

test('isolates cached data by runtime network and rejects writes after invalidation', async () => {
  const savedChrome = globalThis.chrome
  const values = { legacy: 'unscoped' }
  globalThis.chrome = {
    storage: {
      local: {
        get: async key => ({ [key]: values[key] }),
        set: async value => {
          Object.assign(values, value)
        }
      }
    }
  }
  try {
    let valid = true
    const main = new ChromeAssetPriceCacheScope('mainnet', () => valid)
    const testnet = new ChromeAssetPriceCacheScope('testnet', () => true)
    expect(await main.read('legacy')).toBeUndefined()
    await main.write('quotes', 'main')
    expect(await testnet.read('quotes')).toBeUndefined()
    await testnet.write('quotes', 'test')
    valid = false
    await main.write('quotes', 'obsolete')
    expect(await main.read('quotes')).toBe('main')
    expect(await testnet.read('quotes')).toBe('test')
  } finally {
    globalThis.chrome = savedChrome
  }
})

test('clears legacy and both network user caches without letting old scopes restore them', async t => {
  const userKeys = [
    'user_asset_dex_pool_cache_v1',
    'user_asset_market_cache_v1',
    'user_asset_one_click_price_cache_v1',
    'four_meme_price_cache_v1',
    'four_meme_quote_price_cache_v1',
    'defi_llama_market_change_cache_v1'
  ]
  const keys = userKeys.flatMap(key => [
    key,
    getAssetPriceCacheStorageKey('mainnet', key),
    getAssetPriceCacheStorageKey('testnet', key)
  ])
  const publicKey = getAssetPriceCacheStorageKey('mainnet', 'asset_price_cache_v1')
  const values = Object.fromEntries([...keys, publicKey].map(key => [key, 'cached']))
  const delayed = Promise.withResolvers()
  const savedChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = savedChrome
  })
  globalThis.chrome = {
    storage: {
      local: {
        set: async update => {
          if (Object.values(update).includes('pending')) await delayed.promise
          Object.assign(values, update)
        },
        remove: async keys => {
          for (const key of keys) delete values[key]
        }
      }
    }
  }
  const oldScope = new ChromeAssetPriceCacheScope('mainnet')
  const oldWrite = oldScope.write(userKeys[0], 'pending')
  const reset = clearUserAssetPriceCaches()
  const interimScope = new ChromeAssetPriceCacheScope('testnet')
  delayed.resolve()
  await oldWrite
  await reset
  await oldScope.write(userKeys[0], 'obsolete')
  await interimScope.write(userKeys[0], 'obsolete')
  expect(values).toEqual({ [publicKey]: 'cached' })

  const newScope = new ChromeAssetPriceCacheScope('testnet')
  await newScope.write(userKeys[0], 'current')
  expect(values[getAssetPriceCacheStorageKey('testnet', userKeys[0])]).toBe('current')
})

test('sends targeted refresh intent with the active runtime network', async () => {
  const messages = []
  const client = new AssetPriceClient(async message => {
    messages.push(message)
    return { result: null }
  })
  await client.refresh('mainnet', ETH)
  expect(messages).toEqual([{ type: 'REFRESH_ASSET_PRICES', network: 'mainnet', assetId: ETH }])
})

test('disconnects the price port and cancels reconnection when the last listener unsubscribes', t => {
  const savedDocument = globalThis.document
  const savedChrome = globalThis.chrome
  t.after(() => {
    globalThis.document = savedDocument
    globalThis.chrome = savedChrome
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const document = new EventTarget()
  document.visibilityState = 'visible'
  globalThis.document = document
  const ports = []
  globalThis.chrome = {
    runtime: {
      connect: () => {
        const port = {
          onDisconnect: {
            addListener: callback => {
              port.onDrop = callback
            }
          },
          onMessage: {
            addListener: callback => {
              port.onSnapshot = callback
            }
          },
          postMessage: t.mock.fn(),
          disconnect: t.mock.fn()
        }
        ports.push(port)
        return port
      }
    }
  }
  const client = new AssetPriceClient(async () => ({ result: null }))
  const first = client.subscribe(() => {})
  const second = client.subscribe(() => {})
  const port = ports[0]
  expect(ports).toHaveLength(1)
  port.onSnapshot({ network: 'mainnet', revision: 0, prices: market('190') })
  expect(port.postMessage.mock.calls.map(call => call.arguments)).toEqual([[true]])
  first()
  expect(port.disconnect.mock.callCount()).toBe(0)
  second()
  expect(port.disconnect.mock.callCount()).toBe(1)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(port.postMessage.mock.callCount()).toBe(1)

  const last = client.subscribe(() => {})
  expect(ports).toHaveLength(2)
  document.visibilityState = 'hidden'
  ports[1].onDrop()
  t.mock.timers.tick(1_000)
  last()
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(ports).toHaveLength(2)
})
