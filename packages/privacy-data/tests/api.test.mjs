import assert from 'node:assert/strict'
import { test } from 'node:test'
import { refreshScope, respond } from '../src/api.ts'

const MARKET = {
  version: 1,
  generatedAt: '2026-12-07T09:50:00.000Z',
  defillama: null,
  coingecko: null,
  zecstats: null,
  flows: null
}

function fakeStore(latest) {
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
    }
  }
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
