import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFILLAMA_NAMES,
  SOURCES,
  ago,
  copyBehind,
  relevantPulls,
  sourceLate
} from '../scripts/pq-freshness.mjs'
import { COMING_SOON, NOIR_CHAINS, OWN_CHAINS } from '../src/home/privacy/pq.ts'

const NOW = Date.parse('2026-12-17T12:30:00Z')
const MINUTE = 60_000

test('a source counts as late once two of its runs are missed, or when it is missing', () => {
  const source = key => SOURCES.find(item => item.key === key)
  const document = {
    coingecko: { fetchedAt: new Date(NOW - 10 * MINUTE).toISOString() },
    pq: { fetchedAt: new Date(NOW - 50 * MINUTE).toISOString() },
    flows: { fetchedAt: new Date(NOW - 2 * 60 * MINUTE).toISOString() }
  }
  assert.equal(sourceLate(source('coingecko'), document, NOW), false)
  assert.equal(sourceLate(source('pq'), document, NOW), true)
  assert.equal(sourceLate(source('flows'), document, NOW), false)
  assert.equal(sourceLate(source('bonsai'), document, NOW), true)
  assert.equal(sourceLate(source('coingecko'), null, NOW), true)
})

test('our copy of PQ Tracker is behind only once its newer file has been out for half an hour', () => {
  const ours = '2026-12-17T08:46:41.749Z'
  assert.equal(copyBehind(ours, ours, NOW), false)
  assert.equal(copyBehind(ours, new Date(NOW - 10 * MINUTE).toISOString(), NOW), false)
  assert.equal(copyBehind(ours, new Date(NOW - 45 * MINUTE).toISOString(), NOW), true)
})

test('merged pull requests in the window count; busy repositories only for post-quantum work', () => {
  const since = NOW - 7 * 24 * 60 * MINUTE
  const pulls = [
    { title: 'Add EIP: Precompiles for SLH-DSA Verification', merged_at: '2026-12-16T10:00:00Z' },
    { title: 'Fix a typo in EIP-1559', merged_at: '2026-12-16T10:00:00Z' },
    { title: 'Add EIP: ML-DSA accounts', merged_at: null },
    { title: 'Quantum notes', merged_at: '2026-11-01T10:00:00Z' }
  ]
  assert.deepEqual(
    relevantPulls('ethereum/EIPs', pulls, since).map(pull => pull.title),
    ['Add EIP: Precompiles for SLH-DSA Verification']
  )
  // A repository that is all post-quantum work keeps every merged pull request
  assert.deepEqual(
    relevantPulls('valargroup/bonsai', pulls, since).map(pull => pull.title),
    ['Add EIP: Precompiles for SLH-DSA Verification', 'Fix a typo in EIP-1559']
  )
})

test('ages read in minutes, hours or days, and every chain we list has its DefiLlama name', () => {
  assert.equal(ago(new Date(NOW - 5 * MINUTE).toISOString(), NOW), '5 min ago')
  assert.equal(ago(new Date(NOW - 4 * 60 * MINUTE).toISOString(), NOW), '4 h ago')
  assert.equal(ago(new Date(NOW - 3 * 24 * 60 * MINUTE).toISOString(), NOW), '3 days ago')
  const ours = OWN_CHAINS.map(chain => chain.id)
  for (const id of [...NOIR_CHAINS, ...COMING_SOON, ...ours]) assert.ok(DEFILLAMA_NAMES[id], id)
})
