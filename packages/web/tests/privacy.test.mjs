import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  buildDataset,
  chainsOf,
  addressQuery,
  filtersFromQuery,
  filtersToQuery,
  matches,
  NO_FILTERS,
  poolChange,
  segmentOf,
  STALE_AFTER_MS,
  summarize,
  viewFromAddress
} from '../src/home/privacy/dataset.ts'
import {
  formatAgo,
  formatChange,
  formatNetFlow,
  formatShare,
  formatUsd
} from '../src/home/privacy/format.ts'
import {
  fetchMarket,
  needsOf,
  parseCoinGecko,
  parseDefiLlama,
  parseFlow,
  parseMarket,
  parseNeeds,
  parseZecStats
} from '../src/home/privacy/market.ts'
import { postFromOembed } from '../src/home/privacy/oembed.ts'
import { POSTS } from '../src/home/privacy/posts.ts'
import { REGISTRY } from '../src/home/privacy/registry.ts'
import { MARKET_SNAPSHOT } from '../src/home/privacy/snapshot.ts'

const NOW = Date.parse('2026-12-07T10:00:00Z')
const AT = '2026-12-07T09:50:00.000Z'

function entry(overrides) {
  return {
    id: 'example',
    name: 'Example',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: ['Ethereum'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote: null,
    status: 'live',
    why: 'Example.',
    mitigation: 'no-response',
    valuation: { method: 'none', reason: 'Example.' },
    site: null,
    x: null,
    sources: [{ label: 'Docs', url: 'https://example.org' }],
    posts: [],
    lastVerified: '2026-12-07',
    ...overrides
  }
}

const ZECSTATS = {
  price: { usd: 800, change24hPct: 1 },
  network: { height: 3651281 },
  pools: {
    transparent: 12_000_000,
    sprout: 10_000,
    sapling: 250_000,
    orchard: 300_000,
    ironwood: 4_000_000,
    lockbox: 80_000,
    updatedAt: '2026-12-07T09:45:00.000Z',
    deltas: {
      sprout: { d1: 0, d7: 0 },
      sapling: { d1: -100, d7: -2_000 },
      orchard: { d1: -200, d7: -7_000 },
      ironwood: { d1: 4_000, d7: 100_000 }
    }
  }
}

// The post-quantum parts of a market document (privacy/pq.ts; tests/pq.test.mjs covers them)
const PQ = {
  fetchedAt: AT,
  url: 'https://pqtracker.xyz/api/chains.json',
  generatedAt: AT,
  chains: [
    {
      id: 'zcash',
      name: 'Zcash',
      symbol: 'ZEC',
      layer: 'L1',
      parts: {
        accounts: 'public-testnet',
        consensus: 'not-applicable',
        legacy: 'draft-spec',
        apps: 'not-applicable',
        data: 'not-applicable',
        proofs: 'draft-spec',
        bridges: 'research',
        network: 'public-testnet'
      },
      schemes: ['Bonsai'],
      next: { label: 'NU8 on Mainnet', date: '17 Dec 2026 (expected)', deliverable: null },
      usable: 'Bonsai addresses on Testnet.',
      direction: null,
      sources: [{ label: 'ZIP 280', url: 'https://zips.z.cash/zip-0280', date: null }],
      checked: '2026-12-14'
    }
  ]
}
const BONSAI = {
  fetchedAt: AT,
  url: 'https://rpc.zknoir.com/v1/rpc-endpoints',
  chromeStore: false,
  nonStore: true
}

const MARKET = {
  version: 1,
  generatedAt: AT,
  pq: PQ,
  bonsai: BONSAI,
  defillama: {
    fetchedAt: AT,
    url: 'https://api.llama.fi/protocols',
    protocols: {
      'tornado-cash': { tvl: 480e6, change1d: 1, change7d: -15 },
      railgun: { tvl: 90e6, change1d: 1.3, change7d: -8 },
      'zk.money': { tvl: 0.1e6, change1d: 2, change7d: 9 }
    }
  },
  coingecko: {
    fetchedAt: AT,
    url: 'https://api.coingecko.com/api/v3/coins/markets',
    coins: {
      monero: { price: 300, marketCap: 6e9, change24h: 10, change7d: -20 },
      zcash: { price: 800, marketCap: 14e9, change24h: 1, change7d: 8 }
    }
  },
  zecstats: parseZecStats(ZECSTATS, AT),
  flows: {
    fetchedAt: AT,
    url: 'https://api.llama.fi/protocol/',
    since: '2026-12-06T14:12:00Z',
    protocols: {
      'tornado-cash': {
        netWithdrawn: 40e6,
        from: '2026-12-06T00:00:00.000Z',
        to: '2026-12-07T09:00:00.000Z'
      }
    }
  }
}

const ENTRIES = [
  entry({
    id: 'tornado-cash',
    name: 'Tornado Cash',
    valuation: { method: 'defillama', slug: 'tornado-cash' }
  }),
  entry({
    id: 'railgun',
    name: 'Railgun',
    chains: ['Ethereum', 'Arbitrum'],
    valuation: { method: 'defillama', slug: 'railgun' }
  }),
  entry({
    id: 'zk-money',
    name: 'zk.money',
    duplicateOf: 'aztec-connect',
    valuation: { method: 'defillama', slug: 'zk.money' }
  }),
  entry({
    id: 'aztec-connect',
    name: 'Aztec Connect',
    valuation: { method: 'none', reason: 'No figure.' }
  }),
  entry({
    id: 'monero',
    name: 'Monero',
    symbol: 'XMR',
    category: 'token',
    chains: ['Monero'],
    tech: ['ring-signature'],
    proofSystem: 'CLSAG + Bulletproofs+',
    curves: ['ed25519'],
    risk: 'other',
    mitigation: null,
    valuation: { method: 'coingecko-mcap', id: 'monero' }
  }),
  entry({
    id: 'zcash-sapling',
    name: 'Zcash — Sapling',
    symbol: 'ZEC',
    category: 'pool',
    chains: ['Zcash'],
    curves: ['bls12-381'],
    risk: 'bls12-381',
    valuation: { method: 'zecstats', pool: 'sapling' }
  }),
  entry({
    id: 'zcash-sprout',
    name: 'Zcash — Sprout',
    symbol: 'ZEC',
    category: 'pool',
    chains: ['Zcash'],
    curves: ['bn254', 'bls12-381'],
    risk: 'frozen',
    valuation: { method: 'zecstats', pool: 'sprout' }
  }),
  entry({
    id: 'aztec',
    name: 'Aztec Network',
    risk: 'review',
    valuation: { method: 'none', reason: 'No figure.' }
  })
]

test('the market needs cover every valuation, and ZEC’s weekly price with the pools', () => {
  assert.deepEqual(needsOf(ENTRIES), {
    defillama: ['railgun', 'tornado-cash', 'zk.money'],
    coingecko: ['monero', 'zcash'],
    zecstats: true,
    flows: ['railgun', 'tornado-cash', 'zk.money']
  })
  // A needs file published before flows were tracked still reads
  assert.deepEqual(parseNeeds({ defillama: [], coingecko: [], zecstats: false }).flows, [])
})

test('DefiLlama, CoinGecko and ZecStats answers are read and checked', () => {
  const llama = parseDefiLlama(
    [
      { slug: 'railgun', tvl: 90e6, change_1d: 1.3, change_7d: null },
      { slug: 'other', tvl: 1 },
      { slug: 'tornado-cash', tvl: -1 }
    ],
    ['railgun', 'tornado-cash'],
    AT
  )
  assert.deepEqual(llama.protocols, { railgun: { tvl: 90e6, change1d: 1.3, change7d: null } })
  assert.equal(parseDefiLlama({ error: 'rate limited' }, ['railgun'], AT), null)

  const gecko = parseCoinGecko(
    [
      {
        id: 'monero',
        current_price: 300,
        market_cap: 6e9,
        price_change_percentage_24h_in_currency: 10,
        price_change_percentage_7d_in_currency: -20
      },
      // CoinGecko reports 0 when it does not know a coin's market cap
      { id: 'grin', current_price: 0.01, market_cap: 0 }
    ],
    AT
  )
  assert.deepEqual(gecko.coins.monero, { price: 300, marketCap: 6e9, change24h: 10, change7d: -20 })
  assert.equal(gecko.coins.grin.marketCap, null)

  const zec = parseZecStats(ZECSTATS, AT)
  assert.equal(zec.height, 3651281)
  assert.deepEqual(zec.pools.sapling, { zec: 250_000, change1d: -100, change7d: -2_000 })
  assert.equal(
    parseZecStats({ ...ZECSTATS, pools: { ...ZECSTATS.pools, ironwood: 'x' } }, AT),
    null
  )
})

test('a market document survives a round trip and rejects anything else', () => {
  assert.deepEqual(parseMarket(JSON.parse(JSON.stringify(MARKET))), MARKET)
  assert.equal(parseMarket('<!doctype html>'), null)
  assert.equal(parseMarket({ version: 2, generatedAt: AT }), null)
  assert.deepEqual(parseMarket({ version: 1, generatedAt: AT, defillama: 'x' }).defillama, null)
})

test('a source that fails keeps its last figures; a price refresh reads CoinGecko only', async () => {
  const calls = []
  const fakeFetch = async url => {
    calls.push(url)
    if (url.includes('llama')) return new Response('busy', { status: 503 })
    if (url.includes('coingecko')) {
      return Response.json([{ id: 'monero', current_price: 310, market_cap: 6.1e9 }])
    }
    return Response.json(ZECSTATS)
  }
  const now = () => new Date(NOW)
  const all = await fetchMarket(needsOf(ENTRIES), { fetch: fakeFetch, now, previous: MARKET })
  // DefiLlama, CoinGecko, ZecStats, PQ Tracker and the RPC registry; PQ Tracker's answer here
  // is not a chains file, so its last stages stay
  assert.equal(calls.length, 5)
  assert.ok(calls.some(url => url.includes('rpc.zknoir.com')))
  assert.ok(calls.some(url => url.includes('pqtracker.xyz')))
  assert.equal(all.defillama, MARKET.defillama)
  assert.equal(all.pq, MARKET.pq)
  assert.equal(all.bonsai, MARKET.bonsai)
  assert.equal(all.coingecko.coins.monero.price, 310)
  assert.equal(all.zecstats.fetchedAt, new Date(NOW).toISOString())

  calls.length = 0
  const prices = await fetchMarket(needsOf(ENTRIES), {
    fetch: fakeFetch,
    now,
    previous: MARKET,
    scope: 'prices'
  })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].includes('coingecko'))
  assert.equal(prices.zecstats, MARKET.zecstats)
})

test('a pool’s value change combines its balance change with the price change', () => {
  assert.equal(poolChange(100, 0, 10).toFixed(6), (10).toFixed(6))
  assert.equal(poolChange(110, 10, 0).toFixed(6), (10).toFixed(6))
  assert.equal(poolChange(100, null, 10), null)
})

test('the dataset counts each asset once and never counts unknown figures as $0', () => {
  const data = buildDataset(ENTRIES, MARKET, NOW)
  const value = id => data.rows.find(row => row.entry.id === id)
  const sapling = 250_000 * 800
  const sprout = 10_000 * 800
  assert.equal(data.total, 480e6 + 90e6 + 6e9 + sapling + sprout)
  assert.equal(value('zk-money').value, 0.1e6)
  assert.equal(value('zk-money').counted, false)
  assert.equal(value('zk-money').share, null)
  assert.equal(value('aztec').value, null)
  assert.equal(data.rows.at(-1).value, null)
  assert.equal(data.rows[0].entry.id, 'monero')
  assert.equal(segmentOf(data, 'bn254').value, 570e6)
  assert.equal(segmentOf(data, 'bn254').count, 4)
  assert.equal(segmentOf(data, 'bls12-381').value, sapling)
  assert.equal(segmentOf(data, 'frozen').value, sprout)
  assert.equal(value('zcash-sprout').exposed, null)
  assert.equal(value('tornado-cash').exposed, 480e6)
  assert.equal(data.tracked, ENTRIES.length)
  assert.equal(data.valued, 6)
  assert.equal(data.updatedAt, AT)
  assert.equal(data.stale, false)
  assert.equal(buildDataset(ENTRIES, MARKET, Date.parse(AT) + STALE_AFTER_MS + 1).stale, true)
  assert.equal(buildDataset(ENTRIES, null, NOW).total, 0)
})

test('filters combine, search covers names, symbols, curves and proof systems', () => {
  const rows = buildDataset(ENTRIES, MARKET, NOW).rows
  const ids = filters =>
    rows
      .filter(row => matches(row, { ...NO_FILTERS, ...filters }))
      .map(row => row.entry.id)
      .sort()
  assert.deepEqual(ids({ risk: 'bls12-381' }), ['zcash-sapling'])
  assert.deepEqual(ids({ chain: 'Arbitrum' }), ['railgun'])
  assert.deepEqual(ids({ curve: 'bls12-381' }), ['zcash-sapling', 'zcash-sprout'])
  assert.deepEqual(ids({ query: 'xmr' }), ['monero'])
  assert.deepEqual(ids({ query: 'bulletproofs' }), ['monero'])
  assert.equal(ids({ query: 'bn128' }).length, 6)
  assert.deepEqual(ids({ risk: 'bn254', category: 'token' }), [])
  const summary = summarize(rows.filter(row => matches(row, { ...NO_FILTERS, risk: 'bn254' })))
  assert.deepEqual(summary, { count: 4, value: 570e6, exposed: 570e6 })
  assert.equal(chainsOf(rows)[0], 'Monero')
})

test('filters live in the address and unknown values are dropped', () => {
  const filters = { ...NO_FILTERS, risk: 'bn254', chain: 'Ethereum', query: 'tornado ' }
  assert.equal(filtersToQuery(filters), '?risk=bn254&chain=Ethereum&q=tornado')
  assert.deepEqual(filtersFromQuery('?risk=bn254&chain=Ethereum&q=tornado'), {
    ...filters,
    query: 'tornado'
  })
  assert.deepEqual(filtersFromQuery('?risk=sha256&curve=nope&tech=zk'), {
    ...NO_FILTERS,
    tech: 'zk'
  })
  assert.equal(filtersToQuery(NO_FILTERS), '')
})

test('money, shares, changes and ages are written the dashboard’s way', () => {
  assert.equal(formatUsd(11_288_100_000), '$11.29B')
  assert.equal(formatUsd(587_000_000), '$587.0M')
  assert.equal(formatUsd(45_200), '$45.2K')
  assert.equal(formatUsd(12), '<$1K')
  assert.equal(formatUsd(null), 'N/A')
  assert.equal(formatShare(0.052), '5.2%')
  assert.equal(formatShare(0.0072), '0.72%')
  assert.equal(formatShare(0.0009), '<0.1%')
  assert.equal(formatChange(-15.64), '−15.6%')
  assert.equal(formatChange(0.01), '0.0%')
  assert.equal(formatAgo('2026-12-07T09:56:00Z', NOW), '4 min ago')
})

test('an oEmbed answer becomes a post with its text, handle and day', () => {
  const post = postFromOembed('https://x.com/example/status/1', {
    author_name: 'Example Project',
    author_url: 'https://twitter.com/example',
    html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">We are not affected &amp; funds are safe.<br><br>Details: <a href="https://t.co/a">https://t.co/a</a> <a href="https://t.co/b">pic.twitter.com/b</a></p>&mdash; Example Project (@example) <a href="https://twitter.com/example/status/1?ref_src=twsrc%5Etfw">December 6, 2026</a></blockquote>\n'
  })
  assert.deepEqual(post, {
    url: 'https://x.com/example/status/1',
    author: 'Example Project',
    handle: 'example',
    date: '2026-12-06',
    text: 'We are not affected & funds are safe.\n\nDetails: https://t.co/a'
  })
  assert.equal(postFromOembed('https://x.com/a/status/1', { html: '<p>x</p>' }), null)
})

test('every registry entry is complete, consistent and traceable to a source', () => {
  const ids = new Set()
  for (const item of REGISTRY) {
    assert.match(item.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, item.id)
    assert.ok(!ids.has(item.id), `duplicate id ${item.id}`)
    ids.add(item.id)
    assert.ok(item.sources.length > 0, `${item.id} has no source`)
    for (const source of item.sources) assert.match(source.url, /^https:\/\//, item.id)
    assert.match(item.lastVerified, /^\d{4}-\d{2}-\d{2}$/, item.id)
    assert.ok(item.why.trim().length > 0, `${item.id} has no reason`)
    if (item.risk === 'bn254') assert.ok(item.curves.includes('bn254'), `${item.id} lists no BN254`)
    if (item.risk === 'bls12-381') {
      assert.ok(item.curves.includes('bls12-381'), `${item.id} lists no BLS12-381`)
      assert.ok(!item.curves.includes('bn254'), `${item.id} uses BN254: file it under BN254`)
    }
    for (const post of item.posts) {
      assert.match(post.url, /^https:\/\/(?:x|twitter)\.com\/[A-Za-z0-9_]+\/status\/\d+$/, item.id)
      assert.ok(POSTS[post.url], `${post.url} is not saved; run privacy:posts`)
    }
  }
  for (const item of REGISTRY) {
    if (item.duplicateOf)
      assert.ok(ids.has(item.duplicateOf), `${item.id} points at a missing entry`)
  }
})

test('the saved snapshot covers what the registry needs', () => {
  const needs = needsOf(REGISTRY)
  assert.ok(parseMarket(JSON.parse(JSON.stringify(MARKET_SNAPSHOT))))
  if (needs.zecstats) assert.ok(MARKET_SNAPSHOT.zecstats, 'no Zcash pools in the snapshot')
  for (const id of needs.coingecko) {
    assert.ok(MARKET_SNAPSHOT.coingecko?.coins[id], `${id} is missing; run privacy:snapshot`)
  }
})

test('fix progress covers the BN254 class, in order, and counts unset statuses as no response', async () => {
  const { fixProgress, mitigationOf } = await import('../src/home/privacy/dataset.ts')
  const { MITIGATIONS } = await import('../src/home/privacy/types.ts')
  const data = buildDataset(ENTRIES, MARKET, NOW)
  const progress = fixProgress(data)
  assert.deepEqual(
    progress.rows.map(row => row.entry.id),
    ['tornado-cash', 'railgun', 'zk-money', 'aztec-connect']
  )
  assert.deepEqual(
    progress.counts.map(item => item.status),
    MITIGATIONS
  )
  assert.equal(progress.counts.find(item => item.status === 'no-response').count, 4)
  assert.equal(progress.value, 480e6 + 90e6)
  assert.equal(progress.resolved, 0)
  assert.equal(mitigationOf({ ...ENTRIES[0], mitigation: null }), 'no-response')
})

test('every fix status has a label, a colour and a note', async () => {
  const { MITIGATIONS_SHOWN } = await import('../src/home/privacy/labels.ts')
  const { MITIGATIONS } = await import('../src/home/privacy/types.ts')
  for (const status of MITIGATIONS) {
    assert.ok(MITIGATIONS_SHOWN[status].label, status)
    assert.match(MITIGATIONS_SHOWN[status].color, /^#[0-9A-F]{6}$/i, status)
    assert.ok(MITIGATIONS_SHOWN[status].note, status)
  }
})

test('the warning timeline is in order and every line links its source', async () => {
  const { TIMELINE } = await import('../src/home/privacy/timeline.ts')
  for (let index = 0; index < TIMELINE.length; index += 1) {
    const item = TIMELINE[index]
    assert.ok(!Number.isNaN(Date.parse(item.at)) && item.at.endsWith('Z'), item.at)
    assert.match(item.url, /^https:\/\//)
    if (index > 0) assert.ok(Date.parse(TIMELINE[index - 1].at) <= Date.parse(item.at), item.at)
  }
})

const DAY = 86_400
const DEC_5 = Date.parse('2026-12-05T00:00:00Z') / 1000

test('net withdrawals count token balances before the advisory against now, at today’s prices', () => {
  const history = {
    tokens: [
      { date: DEC_5, tokens: { ETH: 120, DAI: 1_000 } },
      { date: DEC_5 + DAY, tokens: { ETH: 100, DAI: 1_000, OLD: 5 } },
      { date: DEC_5 + 2 * DAY + 3_600, tokens: { ETH: 90, DAI: 1_500 } }
    ],
    tokensInUsd: [
      { date: DEC_5, tokens: { ETH: 360_000, DAI: 1_000 } },
      { date: DEC_5 + DAY, tokens: { ETH: 300_000, DAI: 1_000, OLD: 50 } },
      // ETH rose to $4,000: the 10 ETH that left count at that price, the rise itself does not
      { date: DEC_5 + 2 * DAY + 3_600, tokens: { ETH: 360_000, DAI: 1_500 } }
    ]
  }
  const flow = parseFlow(history, '2026-12-06T14:12:00Z')
  // 10 ETH out at $4,000, 500 DAI in, and 5 OLD gone at its last price of $10
  assert.equal(flow.netWithdrawn, 40_000 - 500 + 50)
  assert.equal(flow.from, '2026-12-06T00:00:00.000Z')
  assert.equal(flow.to, new Date((DEC_5 + 2 * DAY + 3_600) * 1000).toISOString())
  // Nothing since the advisory, or nothing before it: no figure
  assert.equal(
    parseFlow({ ...history, tokens: history.tokens.slice(0, 2) }, '2026-12-06T14:12:00Z'),
    null
  )
  assert.equal(parseFlow(history, '2026-12-01T00:00:00Z'), null)
  assert.equal(parseFlow({ error: 'not found' }, '2026-12-06T14:12:00Z'), null)

  assert.deepEqual(formatNetFlow(40e6), { text: '$40.0M out', direction: 'out' })
  assert.deepEqual(formatNetFlow(-36_000), { text: '$36.0K in', direction: 'in' })
  assert.deepEqual(formatNetFlow(-200), { text: '$0', direction: null })
  assert.deepEqual(formatNetFlow(null), { text: 'N/A', direction: null })
})

test('flows are read on the hourly refresh, and a protocol that fails keeps its last figure', async () => {
  const calls = []
  const history = {
    tokens: [
      { date: DEC_5 + DAY, tokens: { ETH: 100 } },
      { date: DEC_5 + 2 * DAY, tokens: { ETH: 99 } }
    ],
    tokensInUsd: [
      { date: DEC_5 + DAY, tokens: { ETH: 300_000 } },
      { date: DEC_5 + 2 * DAY, tokens: { ETH: 297_000 } }
    ]
  }
  const fakeFetch = async url => {
    calls.push(url)
    if (url.endsWith('/protocol/railgun')) return Response.json(history)
    if (url.includes('/protocol/')) return new Response('busy', { status: 503 })
    if (url.includes('coingecko')) return Response.json([])
    if (url.includes('llama')) return Response.json([])
    return Response.json(ZECSTATS)
  }
  const now = () => new Date(NOW)
  const options = { fetch: fakeFetch, now, previous: MARKET }
  await fetchMarket(needsOf(ENTRIES), options)
  assert.equal(calls.filter(url => url.includes('/protocol/')).length, 0)

  const hourly = await fetchMarket(needsOf(ENTRIES), { ...options, scope: 'hourly' })
  assert.equal(calls.filter(url => url.includes('/protocol/')).length, 3)
  assert.equal(hourly.flows.protocols.railgun.netWithdrawn, 3_000)
  assert.equal(hourly.flows.protocols['tornado-cash'], MARKET.flows.protocols['tornado-cash'])
  assert.equal(hourly.flows.protocols['zk.money'], undefined)

  const row = id => buildDataset(ENTRIES, hourly, NOW).rows.find(item => item.entry.id === id)
  assert.equal(row('railgun').netWithdrawn, 3_000)
  assert.equal(row('aztec-connect').netWithdrawn, null)
})

test('the page sets no typeface of its own and keeps to three weights', () => {
  // The page takes DM Sans from the site; a second typeface or a light weight read as careless
  const css = readFileSync(new URL('../src/home/privacy-dashboard.css', import.meta.url), 'utf8')
  for (const [, property, value] of css.matchAll(/(font-family|font)\s*:\s*([^;]+);/g)) {
    assert.equal(value.trim(), 'inherit', `${property}: ${value.trim()}`)
  }
  for (const [, weight] of css.matchAll(/font-weight\s*:\s*([^;]+);/g)) {
    assert.ok(['400', '500', '600'].includes(weight.trim()), `font-weight: ${weight.trim()}`)
  }
})

test('the address opens a tab, and each tab keeps its own address', () => {
  assert.equal(viewFromAddress('', ''), 'bn254')
  assert.equal(viewFromAddress('?view=pq', ''), 'pq')
  assert.equal(viewFromAddress('?risk=bn254&view=pq', ''), 'pq')
  assert.equal(viewFromAddress('', '#post-quantum'), 'pq')
  assert.equal(viewFromAddress('?view=other', '#railgun'), 'bn254')
  assert.equal(addressQuery('bn254', NO_FILTERS), '')
  assert.equal(addressQuery('pq', NO_FILTERS), '?view=pq')
  assert.equal(addressQuery('pq', { ...NO_FILTERS, risk: 'bn254' }), '?risk=bn254&view=pq')
})
