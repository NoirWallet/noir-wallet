import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { fetchMarket } from '../src/home/privacy/market.ts'
import {
  COMING_SOON,
  NOIR_CHAINS,
  NOIR_EVM_CHAINS,
  RPC_REGISTRY_URL,
  SWAP_CHAINS,
  parseBonsai,
  quantumSafeZec,
  readBonsai
} from '../src/home/privacy/pq.ts'

const AT = '2026-12-14T10:00:00.000Z'
const NO_NEEDS = { defillama: [], coingecko: [], zecstats: false, flows: [] }

test('stored flags survive a round trip and anything else is refused', () => {
  const flags = parseBonsai(
    { chains: [{ id: 'zcash-mainnet', bonsaiEnabled: { chromeStore: false, nonStore: true } }] },
    AT
  )
  assert.deepEqual(flags, {
    fetchedAt: AT,
    url: RPC_REGISTRY_URL,
    chromeStore: false,
    nonStore: true
  })
  assert.deepEqual(readBonsai(JSON.parse(JSON.stringify(flags))), flags)
  assert.equal(readBonsai({ ...flags, nonStore: 'yes' }), null)
})

test('the RPC registry says where Quantum-Safe ZEC is on; no flags means off everywhere', () => {
  assert.deepEqual(parseBonsai({ chains: [{ id: 'zcash-mainnet' }] }, AT), {
    fetchedAt: AT,
    url: RPC_REGISTRY_URL,
    chromeStore: false,
    nonStore: false
  })
  assert.equal(parseBonsai({ chains: [{ id: 'zcash-testnet' }] }, AT), null)
  assert.equal(
    parseBonsai({ chains: [{ id: 'zcash-mainnet', bonsaiEnabled: { chromeStore: 1 } }] }, AT),
    null
  )
  assert.equal(parseBonsai([], AT), null)
})

test('Noir’s Quantum-Safe ZEC follows the install channels', () => {
  const flags = (chromeStore, nonStore) => ({
    fetchedAt: AT,
    url: RPC_REGISTRY_URL,
    chromeStore,
    nonStore
  })
  assert.equal(quantumSafeZec(flags(false, false)), 'switching-on')
  assert.equal(quantumSafeZec(null), 'switching-on')
  assert.equal(quantumSafeZec(flags(false, true)), 'rolling-out')
  assert.equal(quantumSafeZec(flags(true, true)), 'live')
})

test('the RPC registry is read every fifteen minutes; a failure keeps the last flags', async () => {
  const calls = []
  let failing = false
  const fakeFetch = async url => {
    calls.push(url)
    if (failing) return new Response('busy', { status: 503 })
    return Response.json({
      chains: [{ id: 'zcash-mainnet', bonsaiEnabled: { chromeStore: true, nonStore: true } }]
    })
  }
  const now = () => new Date(AT)
  const first = await fetchMarket(NO_NEEDS, { fetch: fakeFetch, now })
  assert.deepEqual(calls, [RPC_REGISTRY_URL])
  assert.equal(first.bonsai.chromeStore, true)

  calls.length = 0
  await fetchMarket(NO_NEEDS, { fetch: fakeFetch, now, previous: first, scope: 'prices' })
  assert.deepEqual(calls, [])

  failing = true
  const options = { fetch: fakeFetch, now, previous: first, scope: 'hourly' }
  assert.equal((await fetchMarket(NO_NEEDS, options)).bonsai, first.bonsai)
})

test('the chains in Noir and coming soon match the extension', () => {
  const read = path => readFileSync(new URL(`../../extension/src/${path}`, import.meta.url), 'utf8')
  // The default build: Zcash, the EVM networks and NEAR; Bitcoin and Solana are flagged off
  const flags = read('config/multichain-feature-flags.ts')
  const defaults = flags.match(
    /DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS = Object\.freeze\(\[([^\]]*)\]/
  )[1]
  assert.deepEqual(
    [...defaults.matchAll(/([A-Z]+)_CHAIN_FEATURE_FLAG/g)].map(match => match[1]),
    ['ZCASH', 'EVM', 'NEAR']
  )
  for (const flag of ['BITCOIN', 'SOLANA', 'NEAR']) {
    assert.match(flags, new RegExp(`${flag}_CHAIN_FEATURE_FLAG = 'chain\\.`))
  }
  assert.deepEqual([...COMING_SOON].sort(), ['bitcoin', 'solana'])
  assert.ok(NOIR_CHAINS.includes('near'))
  // The built-in EVM mainnets, by chain ID
  const networks = read('config/networks.ts')
  const mainnets = networks.slice(
    networks.indexOf('export const BUILTIN_EVM_NETWORKS'),
    networks.indexOf('testnet:', networks.indexOf('export const BUILTIN_EVM_NETWORKS'))
  )
  const CHAIN_IDS = {
    1: 'ethereum',
    56: 'bnb-chain',
    8453: 'base',
    42161: 'arbitrum',
    137: 'polygon'
  }
  const ids = [...mainnets.matchAll(/numericChainId: ([\d_]+)/g)].map(
    // Long IDs are written with separators, such as 42_161
    match => CHAIN_IDS[match[1].replaceAll('_', '')]
  )
  assert.ok(!ids.includes(undefined), 'a built-in EVM network the dashboard does not list')
  assert.deepEqual([...ids].sort(), [...NOIR_EVM_CHAINS].sort())
  assert.ok(NOIR_CHAINS.includes('zcash'))
})

test('the Swap chains are the ones the extension lets users choose', () => {
  const model = readFileSync(
    new URL('../../extension/src/core/services/rhea-swap/rhea-swap-model.ts', import.meta.url),
    'utf8'
  )
  const start = model.indexOf('export const RHEA_SWAP_CHAIN_CATALOG')
  const catalog = model.slice(start, model.indexOf('\n])', start))
  // The default build offers only the EVM entries (isSelectableSwapBlockchain)
  const evm = [...catalog.matchAll(/\{[^{}]*\}/g)]
    .map(([entry]) => entry)
    .filter(entry => entry.includes("walletFamily: 'evm'"))
    .map(entry => Number(entry.match(/tokenListChainId: (\d+)/)[1]))
  const builtIn = [1, 56, 137, 8453, 42161]
  const SWAP_IDS = {
    10: 'optimism',
    100: 'gnosis',
    143: 'monad',
    196: 'x-layer',
    999: 'hyperevm',
    4663: 'robinhood-chain',
    9745: 'plasma',
    43114: 'avalanche',
    80094: 'berachain'
  }
  const ids = evm.filter(id => !builtIn.includes(id)).map(id => SWAP_IDS[id])
  assert.ok(!ids.includes(undefined), 'a Swap chain the page does not list')
  assert.deepEqual(ids.sort(), [...SWAP_CHAINS].sort())
})

test('the site neither reads nor cites another post-quantum tracker', () => {
  const root = new URL('../src/', import.meta.url)
  for (const file of readdirSync(root, { recursive: true })) {
    if (!/\.(ts|tsx|css)$/.test(file)) continue
    const text = readFileSync(new URL(file, root), 'utf8')
    assert.doesNotMatch(text, /pq ?tracker|altlayer|altresear/i, file)
  }
})
