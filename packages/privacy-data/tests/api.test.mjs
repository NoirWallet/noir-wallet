import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHECKS_PATH, refreshScope, respond } from '../src/api.ts'
import { checksMessage, isSlackWebhook, postToSlack } from '../src/slack.ts'

const MARKET = {
  version: 1,
  generatedAt: '2026-12-07T09:50:00.000Z',
  defillama: null,
  coingecko: null,
  zecstats: null,
  flows: null
}

function fakeStore(latest, checks = null) {
  const calls = []
  return {
    calls,
    async latest() {
      calls.push('latest')
      return latest
    },
    async refresh(scope) {
      calls.push(`refresh:${scope}`)
      return MARKET
    },
    async checks() {
      calls.push('checks')
      return checks
    }
  }
}

const FINDING = {
  key: 'stage-behind:zcash-nu8-mainnet',
  kind: 'stage-behind',
  alert: true,
  chain: 'zcash',
  message:
    'Zcash: PQ Tracker marks “NU8 <b>” done, dated 17 Dec 2026, but its accounts are still Public testnet & more.',
  source: 'https://github.com/zcash/zips/pull/1569'
}

test('prices refresh every run, TVL and pool balances every fifteen minutes, flows hourly', () => {
  assert.equal(refreshScope(Date.parse('2026-12-07T10:00:00Z')), 'hourly')
  assert.equal(refreshScope(Date.parse('2026-12-07T10:15:00Z')), 'all')
  assert.equal(refreshScope(Date.parse('2026-12-07T10:05:00Z')), 'prices')
  assert.equal(refreshScope(Date.parse('2026-12-07T10:45:00Z')), 'all')
})

test('the API serves the stored document and fills an empty store first', async () => {
  const stored = fakeStore(MARKET)
  const response = await respond(new Request('https://www.zknoir.com/api/privacy'), stored)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /application\/json/)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  assert.deepEqual(await response.json(), MARKET)
  assert.deepEqual(stored.calls, ['latest'])

  const empty = fakeStore(null)
  await respond(new Request('https://www.zknoir.com/api/privacy'), empty)
  assert.deepEqual(empty.calls, ['latest', 'refresh:all'])
})

test('other paths and methods are refused', async () => {
  const store = fakeStore(MARKET)
  assert.equal(
    (await respond(new Request('https://www.zknoir.com/api/privacy-x'), store)).status,
    404
  )
  const post = await respond(
    new Request('https://www.zknoir.com/api/privacy', { method: 'POST' }),
    store
  )
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET, HEAD')
})

test('the PQ Tracker check is served as stored, and as an empty list before the first check', async () => {
  const stored = {
    checkedAt: '2026-12-17T11:00:31.000Z',
    pqGeneratedAt: '2026-12-17T08:46:41.749Z',
    findings: [{ ...FINDING, firstSeen: '2026-12-17T11:00:31.000Z', postedAt: null }]
  }
  const store = fakeStore(MARKET, stored)
  const response = await respond(new Request(`https://www.zknoir.com${CHECKS_PATH}`), store)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  assert.deepEqual(await response.json(), stored)
  assert.deepEqual(store.calls, ['checks'])

  const empty = await respond(
    new Request(`https://www.zknoir.com${CHECKS_PATH}/`),
    fakeStore(MARKET)
  )
  assert.deepEqual(await empty.json(), { checkedAt: null, pqGeneratedAt: null, findings: [] })
  assert.equal(
    (await respond(new Request(`https://www.zknoir.com${CHECKS_PATH}`, { method: 'POST' }), store))
      .status,
    405
  )
})

test('new findings go to Slack as one escaped message, only to Slack webhooks', async () => {
  const { text } = checksMessage([
    FINDING,
    { ...FINDING, key: 'other', source: 'javascript:alert(1)' }
  ])
  const lines = text.split('\n')
  assert.match(
    lines[0],
    /^\*PQ Tracker check\* · 2 to review for the <https:\/\/www\.zknoir\.com\/BN254Monitor\?view=pq\|post-quantum tab>$/
  )
  assert.ok(lines[1].includes('NU8 &lt;b&gt;'))
  assert.ok(lines[1].includes('&amp; more.'))
  assert.ok(lines[1].endsWith(' <https://github.com/zcash/zips/pull/1569|Source>'))
  // A source that is not a plain https link is left out
  assert.ok(!lines[2].includes('javascript:'))
  assert.match(lines.at(-1), /PQ_OVERRIDES/)

  assert.equal(isSlackWebhook('https://hooks.slack.com/services/T0/B0/x'), true)
  assert.equal(isSlackWebhook('https://example.com/hook'), false)
  assert.equal(isSlackWebhook(undefined), false)

  let sent
  await postToSlack(
    'https://hooks.slack.com/services/T0/B0/x',
    { text: 'hi' },
    async (url, init) => {
      sent = { url, body: JSON.parse(init.body) }
      return new Response('ok')
    }
  )
  assert.deepEqual(sent, { url: 'https://hooks.slack.com/services/T0/B0/x', body: { text: 'hi' } })
  await assert.rejects(
    postToSlack(
      'https://hooks.slack.com/services/T0/B0/x',
      { text: 'hi' },
      async () => new Response('no', { status: 404 })
    ),
    /404/
  )
})
