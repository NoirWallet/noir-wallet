import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fetchMarket } from '../src/home/privacy/market.ts'
import {
  COMING_SOON,
  NOIR_CHAINS,
  NOIR_EVM_CHAINS,
  NU8_HEIGHT,
  OWN_CHAINS,
  PQTRACKER_CHAINS,
  PQTRACKER_URL,
  PQ_OVERRIDES,
  RPC_REGISTRY_URL,
  accountStages,
  addOwnChains,
  applyOverrides,
  evmAccounts,
  furthestStage,
  groupChains,
  isDay,
  isPqStale,
  pqUpdatedAt,
  matchesPqSearch,
  parseBonsai,
  parsePqTracker,
  partLabel,
  quantumSafeZec,
  readBonsai,
  readPq,
  schemeFamilies,
  stageStep
} from '../src/home/privacy/pq.ts'
import { BONSAI_SNAPSHOT, PQ_SNAPSHOT } from '../src/home/privacy/pq-snapshot.ts'
import { PQ_METRICS } from '../src/home/privacy/types.ts'

const AT = '2026-12-14T10:00:00.000Z'
const NO_NEEDS = { defillama: [], coingecko: [], zecstats: false, flows: [] }

/** A chain as PQ Tracker's chains.json has it, cut down to the fields the page reads */
function trackerChain(id, accounts, consensus, extra = {}) {
  return {
    id,
    name: id.replace(
      /(^|-)([a-z])/g,
      (_, dash, letter) => `${dash ? ' ' : ''}${letter.toUpperCase()}`
    ),
    symbol: id.slice(0, 3).toUpperCase(),
    layer: ['base', 'arbitrum', 'polygon', 'starknet'].includes(id) ? 'l2' : 'l1',
    lastVerified: '2026-12-14',
    components: {
      accounts: { stage: accounts },
      consensus: { stage: consensus },
      legacyRetirement: { stage: 'research' },
      appsAndContracts: { stage: 'research' },
      dataLayer: { stage: 'not-applicable' },
      proofsAndPrivacy: { stage: 'research' },
      bridgesAndSettlement: { stage: 'research' },
      network: { stage: 'research' }
    },
    keys: { pqSchemes: [{ name: 'ML-DSA-65', family: 'lattice' }] },
    nextMilestone: { shortLabel: 'None', dateLabel: 'No date set' },
    ...extra
  }
}

function tracker(extraChains = []) {
  return {
    generatedAt: AT,
    chains: [
      trackerChain('ethereum', 'devnet-verified', 'devnet-verified', {
        keys: {
          pqSchemes: [
            { name: 'leanSPHINCS' },
            { name: 'ML-DSA-44' },
            { name: 'ML-DSA-65' },
            { name: 'SLH-DSA-SHA2-128s' }
          ]
        },
        nextMilestone: {
          shortLabel: 'Joint devnet & PQ goal',
          dateLabel: '14 Dec 2026 / Q1 2027',
          deliverable: 'A joint devnet with post-quantum signatures.'
        },
        usableToday: 'Nothing on Mainnet yet.',
        pqDirection: '  Hash-based   signatures first. ',
        sources: [
          { label: 'Roadmap', url: 'https://example.com/roadmap', date: '2026-12-01' },
          { label: 'No link', url: 'javascript:alert(1)' },
          { label: 'Devnet', url: 'https://example.com/devnet', date: 'soon' },
          ...Array.from({ length: 8 }, (_, index) => ({
            label: `More ${index}`,
            url: `https://example.com/${index}`
          }))
        ]
      }),
      trackerChain('bnb-chain', 'devnet-verified', 'devnet-verified'),
      trackerChain('base', 'research-only', 'l1-dependent'),
      trackerChain('zcash', 'public-testnet', 'not-applicable', {
        nextMilestone: { shortLabel: 'NU8 on Mainnet', dateLabel: '17 Dec 2026 (expected)' }
      }),
      trackerChain('arbitrum', 'research', 'l1-dependent', { keys: {} }),
      trackerChain('polygon', 'research', 'research', {
        nextMilestone: { shortLabel: 'None', dateLabel: 'Next, no date set' }
      }),
      trackerChain('bitcoin', 'draft-spec', 'not-applicable'),
      trackerChain('solana', 'draft-spec', 'draft-spec'),
      trackerChain('near', 'mainnet-optional', 'research'),
      trackerChain('sui', 'mainnet-optional', 'draft-spec'),
      trackerChain('tron', 'public-testnet', 'public-testnet'),
      trackerChain('pearl', 'mainnet-optional', 'not-applicable'),
      trackerChain('kaia', 'research', 'research'),
      ...extraChains
    ]
  }
}

test('PQ Tracker’s chains are read into the stages the page shows', () => {
  const data = parsePqTracker(tracker(), AT)
  assert.equal(data.url, PQTRACKER_URL)
  assert.equal(data.generatedAt, AT)
  const chain = id => data.chains.find(item => item.id === id)
  assert.deepEqual(chain('ethereum'), {
    id: 'ethereum',
    name: 'Ethereum',
    symbol: 'ETH',
    layer: 'L1',
    parts: {
      accounts: 'devnet',
      consensus: 'devnet',
      legacy: 'research',
      apps: 'research',
      data: 'not-applicable',
      proofs: 'research',
      bridges: 'research',
      network: 'research'
    },
    schemes: ['leanSPHINCS', 'ML-DSA-44', 'ML-DSA-65', 'SLH-DSA-SHA2-128s'],
    next: {
      label: 'Joint devnet & PQ goal',
      date: '14 Dec 2026 / Q1 2027',
      deliverable: 'A joint devnet with post-quantum signatures.'
    },
    usable: 'Nothing on Mainnet yet.',
    direction: 'Hash-based signatures first.',
    // Only https links, at most five; a date that is not a day is dropped
    sources: [
      { label: 'Roadmap', url: 'https://example.com/roadmap', date: '2026-12-01' },
      { label: 'Devnet', url: 'https://example.com/devnet', date: null },
      { label: 'More 0', url: 'https://example.com/0', date: null },
      { label: 'More 1', url: 'https://example.com/1', date: null },
      { label: 'More 2', url: 'https://example.com/2', date: null }
    ],
    checked: '2026-12-14'
  })
  assert.equal(chain('base').parts.accounts, 'research')
  assert.equal(chain('base').parts.consensus, 'follows-l1')
  assert.equal(chain('base').layer, 'L2')
  assert.equal(chain('zcash').parts.consensus, 'not-applicable')
  assert.equal(chain('near').parts.accounts, 'mainnet')
  assert.equal(chain('kaia').usable, null)
  assert.deepEqual(chain('kaia').sources, [])
  assert.deepEqual(chain('arbitrum').schemes, [])
  // A milestone with no name keeps its date; "Next, no date set" reads as no date
  assert.deepEqual(chain('kaia').next, { label: null, date: 'No date set', deliverable: null })
  assert.deepEqual(chain('polygon').next, { label: null, date: 'No date set', deliverable: null })
  // A long text from the source is cut rather than stretching the table
  const long = parsePqTracker(
    tracker([trackerChain('tezos', 'research', 'research', { name: 'T'.repeat(300) })]),
    AT
  )
  assert.ok(long.chains.at(-1).name.length <= 120)
  assert.ok(long.chains.at(-1).name.endsWith('…'))
})

test('a chain without one of the eight parts is refused', () => {
  const partial = trackerChain('tezos', 'research', 'research')
  delete partial.components.network
  assert.equal(parsePqTracker(tracker([partial]), AT), null)
})

test('a chain’s furthest stage skips parts with nothing to replace, and search reads names and schemes', () => {
  const data = parsePqTracker(tracker(), AT)
  const chain = id => data.chains.find(item => item.id === id)
  // Zcash's consensus has nothing to replace; its accounts are on a public testnet
  assert.equal(furthestStage(chain('zcash')), 'public-testnet')
  assert.equal(furthestStage(chain('kaia')), 'research')
  assert.ok(matchesPqSearch(chain('ethereum'), 'eth'))
  assert.ok(matchesPqSearch(chain('ethereum'), 'sphincs'))
  assert.ok(matchesPqSearch(chain('kaia'), '  '))
  assert.ok(!matchesPqSearch(chain('kaia'), 'sphincs'))
})

test('a file with a stage we do not know, a missing chain of ours or a repeated id is refused', () => {
  assert.equal(
    parsePqTracker(tracker([trackerChain('tezos', 'quantum-proof', 'research')]), AT),
    null
  )
  const withoutNear = tracker()
  withoutNear.chains = withoutNear.chains.filter(chain => chain.id !== 'near')
  assert.equal(parsePqTracker(withoutNear, AT), null)
  assert.equal(parsePqTracker(tracker([trackerChain('sui', 'research', 'research')]), AT), null)
  assert.equal(parsePqTracker(tracker([{ id: 'Bad Id', components: {} }]), AT), null)
  assert.equal(parsePqTracker('<!doctype html>', AT), null)
  assert.equal(parsePqTracker({ generatedAt: 'soon', chains: [] }, AT), null)
})

test('stored stages and flags survive a round trip and anything else is refused', () => {
  const data = parsePqTracker(tracker(), AT)
  assert.deepEqual(readPq(JSON.parse(JSON.stringify(data))), data)
  const first = data.chains[0]
  assert.equal(
    readPq({ ...data, chains: [{ ...first, parts: { ...first.parts, accounts: 'soon' } }] }),
    null
  )
  assert.equal(
    readPq({
      ...data,
      chains: [{ ...first, sources: [{ label: 'x', url: 'http://x', date: null }] }]
    }),
    null
  )
  assert.equal(readPq(null), null)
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

test('Noir’s Quantum-Safe ZEC waits for NU8, then follows the install channels', () => {
  const flags = (chromeStore, nonStore) => ({
    fetchedAt: AT,
    url: RPC_REGISTRY_URL,
    chromeStore,
    nonStore
  })
  assert.equal(quantumSafeZec(null, flags(true, true)), 'before-nu8')
  assert.equal(quantumSafeZec(NU8_HEIGHT - 1, flags(true, true)), 'before-nu8')
  assert.equal(quantumSafeZec(NU8_HEIGHT, flags(false, false)), 'switching-on')
  assert.equal(quantumSafeZec(NU8_HEIGHT, null), 'switching-on')
  assert.equal(quantumSafeZec(NU8_HEIGHT, flags(false, true)), 'rolling-out')
  assert.equal(quantumSafeZec(NU8_HEIGHT + 10, flags(true, true)), 'live')
})

test('the table lists Noir’s chains, then those coming soon, then the rest furthest along first', () => {
  const { noir, soon, other } = groupChains(parsePqTracker(tracker(), AT))
  assert.deepEqual(
    noir.map(chain => chain.id),
    NOIR_CHAINS
  )
  assert.deepEqual(
    soon.map(chain => chain.id),
    COMING_SOON
  )
  // Pearl's proof-of-work consensus has nothing to replace, so it leads the chains live on mainnet
  assert.deepEqual(
    other.map(chain => chain.id),
    ['pearl', 'sui', 'tron', 'kaia']
  )
  assert.deepEqual(accountStages(other), [
    { part: 'mainnet', count: 2 },
    { part: 'public-testnet', count: 1 },
    { part: 'research', count: 1 }
  ])
})

test('stages read as PQ Tracker names them, and a proof-of-work consensus is already post-quantum', () => {
  assert.equal(partLabel('devnet', 'accounts'), 'Devnet')
  assert.equal(partLabel('mainnet', 'accounts'), 'Live on mainnet')
  assert.equal(partLabel('not-applicable', 'consensus'), 'Already PQ')
  assert.equal(partLabel('not-applicable', 'accounts'), 'Not applicable')
  assert.equal(partLabel('follows-l1', 'consensus'), 'Follows L1')
  assert.equal(stageStep('research', 'accounts'), 1)
  assert.equal(stageStep('default', 'accounts'), 6)
  assert.equal(stageStep('not-applicable', 'consensus'), 6)
  assert.equal(stageStep('follows-l1', 'consensus'), 0)
})

test('schemes show as families, and the EVM sentence groups Noir’s EVM chains by stage', () => {
  assert.deepEqual(
    schemeFamilies([
      'ML-DSA-44',
      'ML-DSA-65',
      'SLH-DSA-SHA2-128s',
      'UOV (OV-Ip)',
      'Falcon-512',
      'Bonsai'
    ]),
    ['ML-DSA', 'SLH-DSA', 'UOV', 'Falcon', 'Bonsai']
  )
  const groups = evmAccounts(parsePqTracker(tracker(), AT))
  assert.deepEqual(
    groups.map(({ part, chains }) => [part, chains.map(chain => chain.id)]),
    [
      ['devnet', ['ethereum', 'bnb-chain']],
      ['research', ['base', 'arbitrum', 'polygon']]
    ]
  )
})

test('a correction changes only the stage it names, and says so', () => {
  const data = parsePqTracker(tracker(), AT)
  const override = {
    chain: 'polygon',
    part: 'accounts',
    was: 'research',
    stage: 'devnet',
    source: 'https://example.com/polygon-pq-devnet',
    checked: '2026-12-14'
  }
  const { data: corrected, applied } = applyOverrides(data, [override])
  assert.deepEqual(applied, [override])
  assert.equal(corrected.chains.find(chain => chain.id === 'polygon').parts.accounts, 'devnet')
  assert.equal(data.chains.find(chain => chain.id === 'polygon').parts.accounts, 'research')
  // Once PQ Tracker agrees, the correction does nothing
  const agreed = applyOverrides(corrected, [override])
  assert.deepEqual(agreed.applied, [])
  assert.equal(agreed.data, corrected)
  // Nor once PQ Tracker has moved past it: a newer stage is never held back
  const moved = {
    ...data,
    chains: data.chains.map(chain =>
      chain.id === 'polygon'
        ? { ...chain, parts: { ...chain.parts, accounts: 'public-testnet' } }
        : chain
    )
  }
  const later = applyOverrides(moved, [override])
  assert.deepEqual(later.applied, [])
  assert.equal(
    later.data.chains.find(chain => chain.id === 'polygon').parts.accounts,
    'public-testnet'
  )
})

test('every correction names a chain, a stage, a primary source and the day it was checked', () => {
  const ids = new Set(PQ_SNAPSHOT.chains.map(chain => chain.id))
  for (const override of PQ_OVERRIDES) {
    assert.ok(ids.has(override.chain), override.chain)
    assert.ok(PQ_METRICS.includes(override.part), override.part)
    const parts = [
      'research',
      'draft-spec',
      'devnet',
      'public-testnet',
      'mainnet',
      'default',
      'not-applicable',
      'follows-l1'
    ]
    assert.ok(parts.includes(override.was) && parts.includes(override.stage), override.chain)
    assert.notEqual(override.was, override.stage)
    assert.ok(new URL(override.source).protocol === 'https:', override.source)
    assert.ok(isDay(override.checked), override.checked)
  }
})

test('our own entries show only while PQ Tracker does not list the chain', () => {
  const data = parsePqTracker(tracker(), AT)
  const { data: completed, added } = addOwnChains(data)
  assert.deepEqual(
    added.map(chain => chain.id),
    ['bittensor']
  )
  assert.equal(completed.chains.length, data.chains.length + 1)
  // It joins the other chains, not Noir's or those coming soon
  const { noir, soon, other } = groupChains(completed)
  assert.ok(other.includes(added[0]))
  assert.equal([...noir, ...soon].includes(added[0]), false)

  // Once PQ Tracker lists it, whatever stages it gives, its entry is the one shown
  const theirs = { ...added[0], parts: { ...added[0].parts, consensus: 'mainnet' } }
  const listed = { ...data, chains: [...data.chains, theirs] }
  const later = addOwnChains(listed)
  assert.equal(later.data, listed)
  assert.deepEqual(later.added, [])
})

test('our own entries are complete, cite https sources and say they are ours', () => {
  // The same reader the Worker's copy goes through: eight known stages, sources, a checked day
  const stored = { ...PQ_SNAPSHOT, chains: OWN_CHAINS }
  assert.deepEqual(readPq(JSON.parse(JSON.stringify(stored))), stored)
  const tracked = [...NOIR_CHAINS, ...COMING_SOON]
  assert.equal(new Set(OWN_CHAINS.map(chain => chain.id)).size, OWN_CHAINS.length)
  for (const chain of OWN_CHAINS) {
    assert.equal(tracked.includes(chain.id), false, chain.id)
    assert.ok(chain.usable && chain.direction && chain.sources.length > 0, chain.id)
  }
  const page = readFileSync(new URL('../src/home/PqReadiness.tsx', import.meta.url), 'utf8')
  assert.ok(page.includes("Checked by {own ? 'Noir' : 'PQ Tracker'}"))
  assert.ok(page.includes('Added by Noir from primary sources'))
})

test('the saved snapshot is valid and covers every chain the table lists', () => {
  assert.deepEqual(readPq(JSON.parse(JSON.stringify(PQ_SNAPSHOT))), PQ_SNAPSHOT)
  assert.deepEqual(readBonsai(JSON.parse(JSON.stringify(BONSAI_SNAPSHOT))), BONSAI_SNAPSHOT)
  assert.equal(PQ_SNAPSHOT.url, PQTRACKER_URL)
  assert.equal(BONSAI_SNAPSHOT.url, RPC_REGISTRY_URL)
  const ids = PQ_SNAPSHOT.chains.map(chain => chain.id)
  for (const id of [...NOIR_CHAINS, ...COMING_SOON]) assert.ok(ids.includes(id), id)
})

test('PQ Tracker and the RPC registry are read every fifteen minutes; failures keep the last', async () => {
  const calls = []
  const answers = {
    [PQTRACKER_URL]: () => Response.json(tracker()),
    [RPC_REGISTRY_URL]: () =>
      Response.json({
        chains: [{ id: 'zcash-mainnet', bonsaiEnabled: { chromeStore: true, nonStore: true } }]
      })
  }
  let failing = false
  const fakeFetch = async url => {
    calls.push(url)
    if (failing) return new Response('busy', { status: 503 })
    return answers[url]?.() ?? Response.json([])
  }
  const now = () => new Date(AT)
  // Nothing stored yet: the 15-minute refresh fills both
  const first = await fetchMarket(NO_NEEDS, { fetch: fakeFetch, now })
  assert.deepEqual(calls.sort(), [PQTRACKER_URL, RPC_REGISTRY_URL].sort())
  assert.equal(first.pq.chains.length, tracker().chains.length)
  assert.equal(first.bonsai.chromeStore, true)

  calls.length = 0
  const quarter = await fetchMarket(NO_NEEDS, { fetch: fakeFetch, now, previous: first })
  assert.deepEqual(calls.sort(), [PQTRACKER_URL, RPC_REGISTRY_URL].sort())
  assert.notEqual(quarter.pq, first.pq)
  assert.deepEqual(quarter.pq.chains, first.pq.chains)

  calls.length = 0
  await fetchMarket(NO_NEEDS, { fetch: fakeFetch, now, previous: first, scope: 'prices' })
  assert.deepEqual(calls, [])

  failing = true
  const hourly = await fetchMarket(NO_NEEDS, {
    fetch: fakeFetch,
    now,
    previous: first,
    scope: 'hourly'
  })
  assert.equal(hourly.pq, first.pq)
  assert.equal(hourly.bonsai, first.bonsai)
})

test('the page credits PQ Tracker with a link, as its terms ask', () => {
  const page = readFileSync(new URL('../src/home/PqReadiness.tsx', import.meta.url), 'utf8')
  assert.ok(page.includes('PQ Tracker (pqtracker.xyz)'))
  assert.ok(page.includes('PQTRACKER_CHAINS'))
  assert.equal(PQTRACKER_CHAINS, 'https://pqtracker.xyz/chains/')
})

test('the chains in Noir and coming soon match the extension', () => {
  const read = path => readFileSync(new URL(`../../extension/src/${path}`, import.meta.url), 'utf8')
  // The default build: Zcash and the EVM networks; Bitcoin, Solana and NEAR are flagged off
  const flags = read('config/multichain-feature-flags.ts')
  const defaults = flags.match(
    /DEFAULT_ENABLED_CHAIN_FEATURE_FLAGS = Object\.freeze\(\[([^\]]*)\]/
  )[1]
  assert.deepEqual(
    [...defaults.matchAll(/([A-Z]+)_CHAIN_FEATURE_FLAG/g)].map(match => match[1]),
    ['ZCASH', 'EVM']
  )
  for (const flag of ['BITCOIN', 'SOLANA', 'NEAR']) {
    assert.match(flags, new RegExp(`${flag}_CHAIN_FEATURE_FLAG = 'chain\\.`))
  }
  assert.deepEqual(COMING_SOON, ['bitcoin', 'solana', 'near'])
  // The built-in EVM mainnets, by chain ID
  const networks = read('config/networks.ts')
  const mainnets = networks.slice(
    networks.indexOf('export const BUILTIN_EVM_NETWORKS'),
    networks.indexOf('testnet:', networks.indexOf('export const BUILTIN_EVM_NETWORKS'))
  )
  const PQTRACKER_IDS = {
    1: 'ethereum',
    56: 'bnb-chain',
    8453: 'base',
    42161: 'arbitrum',
    137: 'polygon'
  }
  const ids = [...mainnets.matchAll(/numericChainId: ([\d_]+)/g)].map(
    // Long IDs are written with separators, such as 42_161
    match => PQTRACKER_IDS[match[1].replaceAll('_', '')]
  )
  assert.ok(!ids.includes(undefined), 'a built-in EVM network the dashboard does not list')
  assert.deepEqual([...ids].sort(), [...NOIR_EVM_CHAINS].sort())
  assert.ok(NOIR_CHAINS.includes('zcash'))
})

test('the tab shows when its data was last read, and marks it stale after two hours', () => {
  const stages = { ...PQ_SNAPSHOT, fetchedAt: '2026-12-17T10:00:30.000Z' }
  const flags = { ...BONSAI_SNAPSHOT, fetchedAt: '2026-12-17T10:15:02.000Z' }
  // The older of the two reads
  assert.equal(pqUpdatedAt(stages, flags), '2026-12-17T10:00:30.000Z')
  assert.equal(
    pqUpdatedAt({ ...stages, fetchedAt: '2026-12-17T11:00:00.000Z' }, flags),
    flags.fetchedAt
  )
  const at = Date.parse('2026-12-17T10:00:30.000Z')
  assert.equal(isPqStale('2026-12-17T10:00:30.000Z', at + 90 * 60_000), false)
  assert.equal(isPqStale('2026-12-17T10:00:30.000Z', at + 2 * 60 * 60_000 + 1), true)
  assert.equal(isPqStale('soon', at), true)
})

test('Zcash’s accounts read as live on mainnet now that NU8 is active, citing ZIP 280', () => {
  const zcash = PQ_OVERRIDES.find(override => override.chain === 'zcash')
  assert.deepEqual(
    { part: zcash.part, was: zcash.was, stage: zcash.stage, source: zcash.source },
    {
      part: 'accounts',
      was: 'public-testnet',
      stage: 'mainnet',
      source: 'https://zips.z.cash/zip-0280'
    }
  )
  // PQ Tracker's file still says Public testnet: the page shows Live on mainnet and says why
  const { data, applied } = applyOverrides(parsePqTracker(tracker(), AT))
  assert.equal(data.chains.find(chain => chain.id === 'zcash').parts.accounts, 'mainnet')
  assert.ok(applied.includes(zcash))
})
