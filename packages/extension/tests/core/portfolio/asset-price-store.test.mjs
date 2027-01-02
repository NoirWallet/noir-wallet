import { test } from 'node:test'
import { expect } from '@playwright/test'
import { AssetPriceStore } from '../../../src/background/portfolio/asset-price-host.ts'
import { resolveEvmNetworkCatalog } from '../../../src/core/chains/evm-runtime-config.ts'
import { DEFAULT_CHAIN_ENDPOINT_SETTINGS } from '../../../src/core/chains/chain-endpoint-settings.ts'
import {
  hasRetryablePortfolioPriceGap,
  getPortfolioAssetUsdValue
} from '../../../src/core/portfolio/portfolio-fiat.ts'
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
  clearUserAssetPriceCaches,
  getAssetPriceCacheStorageKey
} from '../../../src/store/price/chrome-asset-price-cache-scope.ts'
import { AssetPriceClient } from '../../../src/services/market/index.ts'
import { readDefiLlamaSwapPrice } from '../../../src/services/market/defi-llama-swap-price.ts'
import { resolveAssetPriceSnapshot } from '../../../src/core/prices/asset-price-snapshot.ts'
import { createAssetPriceRuntime } from '../../../src/background/portfolio/asset-price-runtime.ts'

globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash', 'chain.evm']

function createStore(network, { createSources, ...options } = {}) {
  const createRuntime = createAssetPriceRuntime(network)
  return new AssetPriceStore(network, {
    ...options,
    createRuntime(configuration, scope, poolCache, isCurrent, readBatch) {
      const runtime = createRuntime(configuration, scope, poolCache, isCurrent, readBatch)
      return createSources
        ? { ...runtime, prices: createSources(configuration, isCurrent) }
        : runtime
    }
  })
}

const NOW = Date.parse('2026-11-26T00:00:00Z')
const BASE_ETH = 'eip155:8453/slip44:60'
const ETH = 'eip155:1/slip44:60'
const TOWNS_ADDRESS = '0x00000000a22c618fd6b4d7e9a335c4b96b189a38'
const TOWNS = `eip155:8453/erc20:${TOWNS_ADDRESS}`
const TOWNS_KEY = `base:${TOWNS_ADDRESS}`
const USDC = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

const demand = (visible, { assets = false, swapAssetIds = [] } = {}) => ({
  kind: 'demand',
  network: 'mainnet',
  visible,
  assets,
  swapAssetIds
})

function connectPriceStore(store) {
  const onMessage = new EventTarget()
  const onDisconnect = new EventTarget()
  store.attach({
    postMessage: () => {},
    onMessage: {
      addListener: listener =>
        onMessage.addEventListener('message', event => listener(event.detail))
    },
    onDisconnect: {
      addListener: listener => onDisconnect.addEventListener('disconnect', listener)
    }
  })
  return {
    send: message => onMessage.dispatchEvent(new CustomEvent('message', { detail: message })),
    close: () => onDisconnect.dispatchEvent(new Event('disconnect'))
  }
}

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

test('resolves one valuation per asset without conflating catalog listings by symbol', () => {
  const catalog = (assetId, priceUsd, ageMs = 0) => ({
    assetId,
    priceUsd,
    updatedAt: new Date(NOW - ageMs).toISOString()
  })
  const protocolOnly = catalogPriceAssetId('confidential', 'foreign-eth')
  const observations = [
    catalog(ETH, '200'),
    catalog(BASE_ETH, '158'),
    catalog(BASE_ETH, '160', 1000),
    catalog(protocolOnly, '20'),
    catalog(BASE_ETH, '5', ASSET_PRICE_EXPIRES_MS + 1)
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
    assetId: catalogPriceAssetId('confidential', tokenId),
    priceUsd: '20',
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

test('coalesces selected-token lookups, preserves primary prices, and expires the fallback', async () => {
  let now = NOW
  let requests = 0
  const store = createStore('mainnet', {
    now: () => now,
    createSources: () => ({
      readCached: async () => market('200'),
      refresh: async () => market('200')
    }),
    readSwapPrice: (assetId, decimals, clock) =>
      readDefiLlamaSwapPrice(assetId, decimals, clock, async () => {
        requests++
        return Response.json({
          coins: {
            [TOWNS_KEY]: { decimals: 18, price: 0.0009, confidence: 0.99, timestamp: NOW / 1000 }
          }
        })
      })
  })
  await store.readCached()
  await store.refreshSwapPrice(ETH, 18)
  expect(requests).toBe(0)

  const results = await Promise.all([
    store.refreshSwapPrice(TOWNS, 18),
    store.refreshSwapPrice(TOWNS, 18)
  ])
  for (const model of results) {
    const quote = findAssetPrice(model, TOWNS)
    expect(quote?.priceUsd).toBe('0.0009')
    expect(isFreshWalletAssetPrice(quote, now)).toBe(false)
  }
  await store.refreshSwapPrice(TOWNS, 18)
  expect(requests).toBe(1)
  expect(findAssetPrice(await store.refresh(), TOWNS)?.priceUsd).toBe('0.0009')
  now += ASSET_PRICE_EXPIRES_MS + 1
  expect(findAssetPrice(await store.readCached(), TOWNS)).toBeNull()
})

test('rejects selected-token prices with the wrong identity, decimals, confidence, or timestamp', async () => {
  const row = { decimals: 18, price: 0.0009, confidence: 0.99, timestamp: NOW / 1000 }
  for (const coins of [
    { [`ethereum:${TOWNS_ADDRESS}`]: row },
    { [TOWNS_KEY]: { ...row, decimals: 6 } },
    { [TOWNS_KEY]: { ...row, confidence: 0.3 } },
    { [TOWNS_KEY]: { ...row, timestamp: (NOW - ASSET_PRICE_EXPIRES_MS) / 1000 - 1 } }
  ]) {
    const quote = await readDefiLlamaSwapPrice(
      TOWNS,
      18,
      () => NOW,
      async (url, options) => {
        expect(new URL(url).pathname).toBe(`/prices/current/${TOWNS_KEY}`)
        expect(options.credentials).toBe('omit')
        return Response.json({ coins })
      }
    )
    expect(quote).toBeNull()
  }
})

test('hydrates a new generation while an obsolete refresh is still pending', async () => {
  let resolveOld
  let oldGeneration
  let refreshStarts = 0
  const store = createStore('mainnet', {
    createSources: ({ protocolAssets }, isCurrent) => {
      if (protocolAssets) {
        return { readCached: async () => market('220'), refresh: async () => market('220') }
      }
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
    now: () => NOW
  })
  await store.readCached()
  const full = store.refresh()
  const targeted = store.refresh(ETH)
  await Promise.resolve()
  expect(refreshStarts).toBe(1)
  store.configure({ protocolAssets: [] })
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
  const store = createStore('mainnet', {
    createSources: () => ({
      readCached: async () => full,
      refresh: async assetId => {
        calls.push(assetId)
        return assetId ? targeted : full
      }
    }),
    now: () => NOW
  })
  const all = store.refresh()
  const bundled = store.refresh(ETH)
  const custom = store.refresh(customAssetId)
  expect(store.refresh(customAssetId)).toBe(custom)
  expect(findAssetPrice(await all, customAssetId)).toBeNull()
  expect(findAssetPrice(await bundled, ETH)?.priceUsd).toBe('190')
  expect(findAssetPrice(await custom, customAssetId)?.priceUsd).toBe('25')
  expect(calls).toEqual([undefined, customAssetId])
})

test('keeps history availability scoped to the store network', async t => {
  const savedChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = savedChrome
  })
  globalThis.chrome = { storage: { local: { get: async () => ({}) } } }
  const mainnet = createStore('mainnet')
  const testnet = createStore('testnet')
  expect(await mainnet.getMarketHistory(ETH, '1d', 'read')).toEqual({
    result: null,
    availableRanges: ['1d', '1w', '1m', '3m', '1y', 'all']
  })
  expect(await testnet.getMarketHistory(ETH, '1d', 'read')).toEqual({ status: 'unsupported' })
  expect(await testnet.getMarketHistory('bad-id', '1d', 'read')).toEqual({
    error: 'Invalid asset market history request'
  })
})

test('prices only configured known native assets and retries missing quotes across network changes', async context => {
  const savedChrome = globalThis.chrome
  context.after(() => {
    globalThis.chrome = savedChrome
  })
  const priceKey = getAssetPriceCacheStorageKey('mainnet', 'asset_price_cache_v1')
  const storage = {}
  globalThis.chrome = { storage: { local: { get: async key => ({ [key]: storage[key] }) } } }
  const customEvmNetworks = resolveEvmNetworkCatalog('mainnet', {
    ...DEFAULT_CHAIN_ENDPOINT_SETTINGS,
    customEvmNetworks: [100, 123456].map(numericChainId => ({
      chainId: `eip155:${numericChainId}`,
      numericChainId,
      displayName: numericChainId === 100 ? 'Gnosis' : 'Unknown',
      nativeCurrency: { name: 'xDAI', symbol: 'xDAI', decimals: 18 },
      rpc: { protocol: 'evm-json-rpc', label: 'RPC', url: 'https://rpc.example' }
    }))
  }).filter(network => network.source === 'custom')
  const store = createStore('mainnet')
  const assetId = 'eip155:100/slip44:700'
  const holding = {
    asset: { id: assetId, kind: 'native' },
    metadata: { decimals: 18 },
    balance: { totalRaw: '1002500000000000000' }
  }
  store.configure({ customEvmNetworks })
  const missing = await store.readCached()
  expect(missing.missingAssetIds).toContain(assetId)
  expect(missing.missingAssetIds).not.toContain('eip155:123456/slip44:60')
  expect(hasRetryablePortfolioPriceGap({ assets: [holding] }, missing)).toBe(true)
  const now = Date.now()
  storage[priceKey] = {
    version: 1,
    fetchedAt: now,
    quotes: [{ assetId, priceUsd: '0.98', sourceUpdatedAt: now }]
  }
  store.configure({ customEvmNetworks })
  expect(getPortfolioAssetUsdValue(holding, await store.readCached())).toBe('0.98245')
  store.configure({})
  expect(findAssetPrice(await store.readCached(), assetId)).toBeNull()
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
  const keys = [
    'coin_gecko_market_change_cache_v1',
    ...userKeys.flatMap(key => [
      key,
      getAssetPriceCacheStorageKey('mainnet', key),
      getAssetPriceCacheStorageKey('testnet', key)
    ])
  ]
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

test('shares visible refresh across multiple extension windows and stops when all are hidden', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const previousChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = previousChrome
  })
  const alarms = new Map()
  globalThis.chrome = {
    alarms: {
      get: async name => alarms.get(name),
      create: async (name, properties) => {
        alarms.set(name, properties)
      },
      clear: async name => alarms.delete(name)
    }
  }
  const refresh = t.mock.fn(async () => market('190'))
  const requests = []
  let finishRequest
  const store = createStore('mainnet', {
    createSources: () => ({ readCached: async () => market('190'), refresh }),
    readBatchPrices: ids => {
      requests.push(ids)
      return new Promise(resolve => {
        finishRequest = resolve
      })
    },
    now: () => NOW
  })
  const first = connectPriceStore(store)
  const second = connectPriceStore(store)
  first.send(demand(true, { assets: true }))
  second.send(demand(true, { assets: true }))
  await new Promise(resolve => setImmediate(resolve))
  expect(refresh.mock.callCount()).toBe(1)
  expect(requests).toHaveLength(1)
  expect(requests[0]).toEqual(expect.arrayContaining([ETH, BASE_ETH]))
  expect(requests[0]).not.toContain(TOWNS)
  expect(alarms.size).toBe(1)
  t.mock.timers.tick(5_000)
  expect(requests).toHaveLength(1)
  finishRequest([
    {
      ...market('220').quotes[0],
      source: 'rhea-batch',
      sourceUpdatedAt: NOW - ASSET_PRICE_EXPIRES_MS
    }
  ])
  await new Promise(resolve => setImmediate(resolve))
  expect(findAssetPrice(await store.readCached(), ETH)?.priceUsd).toBe('220')
  t.mock.timers.tick(4_999)
  expect(requests).toHaveLength(1)
  t.mock.timers.tick(1)
  expect(requests).toHaveLength(2)
  finishRequest([])
  await new Promise(resolve => setImmediate(resolve))
  expect(findAssetPrice(await store.readCached(), ETH)?.priceUsd).toBe('220')
  expect(refresh.mock.callCount()).toBe(1)
  first.close()
  alarms.clear()
  store.onAlarm()
  await new Promise(resolve => setImmediate(resolve))
  expect(refresh.mock.callCount()).toBe(2)
  expect(alarms.size).toBe(1)
  second.send(demand(false))
  t.mock.timers.tick(15_000)
  expect(requests).toHaveLength(2)
  store.onAlarm()
  await new Promise(resolve => setImmediate(resolve))
  expect(refresh.mock.callCount()).toBe(2)
  expect(alarms.size).toBe(0)
})

test('shares one fast timer across Assets and the current supported Swap pair', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const savedChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = savedChrome
  })
  globalThis.chrome = {
    alarms: { get: async () => undefined, create: async () => {}, clear: async () => {} }
  }
  const refresh = t.mock.fn(async () => market('190'))
  const readBatchPrices = t.mock.fn(async () => [])
  const store = createStore('mainnet', {
    createSources: () => ({ readCached: async () => market('190'), refresh }),
    readBatchPrices,
    now: () => NOW
  })
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const passive = connectPriceStore(store)
  passive.send(demand(true))
  await settle()
  t.mock.timers.tick(5_000)
  expect(refresh.mock.callCount()).toBe(1)
  expect(readBatchPrices.mock.callCount()).toBe(0)

  const main = connectPriceStore(store)
  const shield = connectPriceStore(store)
  main.send(demand(true, { swapAssetIds: [ETH, USDC] }))
  await settle()
  expect(readBatchPrices.mock.calls.map(call => call.arguments[0])).toEqual([[ETH, USDC]])
  t.mock.timers.tick(4_999)
  expect(readBatchPrices.mock.callCount()).toBe(1)
  t.mock.timers.tick(1)
  await settle()
  expect(readBatchPrices.mock.calls.at(-1).arguments[0]).toEqual([ETH, USDC])

  const assets = connectPriceStore(store)
  assets.send(demand(true, { assets: true }))
  await settle()
  const beforeTick = readBatchPrices.mock.callCount()
  t.mock.timers.tick(5_000)
  await settle()
  expect(readBatchPrices.mock.callCount()).toBe(beforeTick + 1)
  expect(readBatchPrices.mock.calls.at(-1).arguments[0]).toEqual(
    expect.arrayContaining([BASE_ETH, ETH, USDC])
  )

  assets.close()
  main.send(demand(true))
  shield.send(demand(true, { swapAssetIds: [BASE_ETH, 'catalog:rhea/unmapped'] }))
  await settle()
  t.mock.timers.tick(5_000)
  await settle()
  expect(readBatchPrices.mock.calls.at(-1).arguments[0]).toEqual([BASE_ETH])

  const beforePicker = readBatchPrices.mock.callCount()
  const picker = { kind: 'picker', network: 'mainnet', assetIds: [TOWNS] }
  shield.send({ ...picker, assetIds: Array(51).fill(TOWNS) })
  shield.send(picker)
  await settle()
  expect(readBatchPrices.mock.callCount()).toBe(beforePicker + 1)
  expect(readBatchPrices.mock.calls.at(-1).arguments[0]).toEqual([TOWNS])
  t.mock.timers.tick(5_000)
  await settle()
  expect(readBatchPrices.mock.calls.at(-1).arguments[0]).toEqual([BASE_ETH])

  shield.close()
  const afterClose = readBatchPrices.mock.callCount()
  t.mock.timers.tick(10_000)
  expect(readBatchPrices.mock.callCount()).toBe(afterClose)
  store.onAlarm()
  await settle()
  expect(refresh.mock.callCount()).toBe(2)
})

test('sends scoped demand and one-shot picker requests through the existing price port', async t => {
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
  expect(port.postMessage.mock.calls.map(call => call.arguments)).toEqual([[demand(true)]])
  const releasePair = client.requestDemand('mainnet', { kind: 'swap', assetIds: [ETH, USDC] })
  await Promise.resolve()
  expect(port.postMessage.mock.calls.at(-1).arguments).toEqual([
    demand(true, { swapAssetIds: [USDC, ETH] })
  ])
  const candidates = Array.from(
    { length: 55 },
    (_, index) => `eip155:1/erc20:0x${(index + 1).toString(16).padStart(40, '0')}`
  )
  client.requestPickerPrices('mainnet', ['catalog:rhea/unmapped', ...candidates])
  await Promise.resolve()
  expect(port.postMessage.mock.calls.at(-1).arguments).toEqual([
    { kind: 'picker', network: 'mainnet', assetIds: candidates.slice(0, 50) }
  ])
  client.requestPickerPrices('mainnet', [TOWNS])()
  await Promise.resolve()
  expect(port.postMessage.mock.callCount()).toBe(3)
  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(port.postMessage.mock.calls.at(-1).arguments).toEqual([demand(false)])
  releasePair()
  first()
  expect(port.disconnect.mock.callCount()).toBe(0)
  second()
  expect(port.disconnect.mock.callCount()).toBe(1)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(port.postMessage.mock.callCount()).toBe(4)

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
