import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shieldScratchApiBase } from '../src/activities/config.ts'
import {
  ShieldScratchApiError,
  getCampaign,
  getCodes,
  scratchAll,
  scratchCode,
  unlockCodes
} from '../src/activities/christmas/api.ts'
import {
  clearCachedCampaign,
  readCachedCampaign,
  writeCachedCampaign
} from '../src/activities/christmas/campaign-cache.ts'
import { sessionFromCodes } from '../src/activities/christmas/session.ts'
import {
  drawsSoFar,
  oddsPercent,
  prizeTiersView
} from '../src/activities/christmas/view.ts'
import { isValidPostLink } from '../src/activities/christmas/post-link.ts'
import { shieldWinApiBase } from '../src/activities/shield-and-win/api.ts'
import { buildXIntentUrl } from '../src/activities/shared/x-intent.ts'

const WALLET = `0x${'ab'.repeat(20)}`

function campaign(overrides = {}) {
  return {
    id: 3,
    name: 'Shield & Scratch STG',
    status: 'ACTIVE',
    start_time: 1_798_094_847,
    end_time: 1_798_502_399,
    unit_usd: '44',
    tolerance_usd: '1',
    denom: 100,
    seed_commitment: 'ef2f4c8d1f63965e73b0d31afaa76c5fa670391674c42c248f037351a27e11a2',
    prizes: [
      { tier: 'GRAND', amount: '0.0005', slots: 16, max_winners: 5, revealed_count: 2 },
      { tier: 'SECOND', amount: '0.0004', slots: 16, max_winners: 5, revealed_count: 1 },
      { tier: 'THIRD', amount: '0.0003', slots: 16, max_winners: 10, revealed_count: 0 },
      { tier: 'FOURTH', amount: '0.0002', slots: 16, max_winners: 20, revealed_count: 0 },
      { tier: 'FIFTH', amount: '0.0001', slots: 16, max_winners: 100, revealed_count: 4 }
    ],
    ...overrides
  }
}

function lockedCode(overrides = {}) {
  return { code: 'K7QF2M9XAB3CDE4F', status: 'LOCKED', source: 'SHIELD', ...overrides }
}

function readyCode(overrides = {}) {
  return { code: 'M2NP5R7TUV6WXY3Z', status: 'READY', source: 'SHIELD', ...overrides }
}

function loseCode(overrides = {}) {
  return {
    code: 'Q4RS6T2UVW5XYZ7A',
    status: 'SCRATCHED',
    source: 'BONUS',
    prize_tier: 'NONE',
    scratched_at: 1_798_800_000_000,
    ...overrides
  }
}

function winCode(overrides = {}) {
  return {
    code: 'WINCODE000000001',
    status: 'SCRATCHED',
    source: 'SHIELD',
    prize_tier: 'FIFTH',
    reward_amount: '0.0001',
    payout_status: 'SUCCESS',
    tx_hash: `0x${'ab'.repeat(32)}`,
    scratched_at: 1_798_800_000_000,
    ...overrides
  }
}

function jsonResponse(body, status = 200) {
  return Response.json(body, { status })
}

function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return items.has(key) ? items.get(key) : null
    },
    setItem(key, value) {
      items.set(key, String(value))
    },
    removeItem(key) {
      items.delete(key)
    }
  }
}

test('buildXIntentUrl puts the post text on the X tweet intent', () => {
  const url = new URL(buildXIntentUrl({ text: 'Shield & Scratch' }))
  assert.equal(url.origin + url.pathname, 'https://x.com/intent/tweet')
  assert.equal(url.searchParams.get('text'), 'Shield & Scratch')
  assert.equal(url.searchParams.get('url'), null)
})

test('buildXIntentUrl includes an optional url', () => {
  const url = new URL(
    buildXIntentUrl({
      text: 'Shield & Scratch',
      url: 'https://zknoir.com/campaign/christmas'
    })
  )
  assert.equal(url.searchParams.get('text'), 'Shield & Scratch')
  assert.equal(url.searchParams.get('url'), 'https://zknoir.com/campaign/christmas')
})

test('post links accept x.com and twitter.com status URLs', () => {
  for (const value of [
    'https://x.com/noir_wallet/status/1234567890',
    'https://www.x.com/noir_wallet/status/1234567890',
    'https://twitter.com/noir_wallet/status/1234567890',
    'https://www.twitter.com/noir_wallet/status/1234567890?s=20',
    'https://x.com/noir_wallet/status/1234567890#share'
  ]) {
    assert.equal(isValidPostLink(value), true, value)
  }
})

test('post links reject other strings', () => {
  for (const value of [
    '',
    'not a link',
    'http://x.com/noir_wallet/status/1234567890',
    'https://x.com/noir_wallet',
    'https://x.com/intent/tweet?text=hi',
    'https://example.com/noir_wallet/status/1234567890',
    'https://x.com/noir_wallet/status/abc'
  ]) {
    assert.equal(isValidPostLink(value), false, value)
  }
})

test('christmas uses the test scratch API and shield and win stays on production', () => {
  assert.equal(shieldScratchApiBase(), 'https://apinoir.refburrow.top/v1/shield-scratch')
  assert.equal(shieldWinApiBase(), 'https://api.zknoir.com/v1/shield-win')
})

test('campaign and codes parse, and a non-zero body code is a business error', async () => {
  const seen = []
  const live = await getCampaign(undefined, async (url, options) => {
    seen.push(url)
    assert.equal(options.method, 'GET')
    assert.equal(options.cache, 'no-store')
    return jsonResponse({ code: 0, data: campaign() })
  })
  assert.deepEqual(seen, [`${shieldScratchApiBase()}/campaign`])
  assert.equal(live?.unit_usd, '44')
  assert.equal(live?.prizes[0].amount, '0.0005')
  assert.equal(typeof live?.prizes[0].amount, 'string')

  const missing = await getCampaign(undefined, async () =>
    jsonResponse({ code: 4004, message: 'campaign does not exist' }, 200)
  )
  assert.equal(missing, null)

  const empty = await getCampaign(undefined, async () => jsonResponse({ code: 0, data: null }))
  assert.equal(empty, null)

  const snapshot = await getCodes(WALLET, undefined, async url => {
    const parsed = new URL(url)
    assert.equal(parsed.origin + parsed.pathname, `${shieldScratchApiBase()}/codes`)
    assert.equal(parsed.searchParams.get('wallet_address'), WALLET)
    assert.equal(parsed.searchParams.get('page_size'), '100')
    return jsonResponse({
      code: 0,
      data: {
        unlocked: true,
        total: 3,
        page_size: 100,
        page_number: 1,
        list: [readyCode(), loseCode(), winCode()]
      }
    })
  })
  assert.equal(snapshot.unlocked, true)
  assert.equal(snapshot.list[1].prize_tier, 'NONE')
  assert.equal(snapshot.list[2].reward_amount, '0.0001')
  assert.equal(snapshot.list[2].tx_hash, `0x${'ab'.repeat(32)}`)

  await unlockCodes(WALLET, 'https://x.com/noir_wallet/status/1234567890', undefined, async (url, options) => {
    assert.equal(url, `${shieldScratchApiBase()}/unlock`)
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), {
      wallet_address: WALLET,
      post_url: 'https://x.com/noir_wallet/status/1234567890'
    })
    return jsonResponse({ code: 0, data: null })
  })

  await assert.rejects(
    () =>
      getCampaign(undefined, async () =>
        jsonResponse({ code: -500, message: 'campaign is temporarily unavailable' }, 200)
      ),
    error => {
      assert.ok(error instanceof ShieldScratchApiError)
      assert.equal(error.code, -500)
      return true
    }
  )
  await assert.rejects(
    () => getCampaign(undefined, async () => jsonResponse({ code: 0, data: campaign({ unit_usd: 44 }) })),
    /invalid response/
  )
  await assert.rejects(
    () =>
      getCodes(WALLET, undefined, async () =>
        jsonResponse({
          code: 0,
          data: { unlocked: true, total: 1, page_number: 1, list: [winCode({ reward_amount: 0.0001 })] }
        })
      ),
    /invalid response/
  )
})

test('odds, draws, and prize badges come from campaign prize fields', () => {
  const live = campaign()
  assert.equal(oddsPercent(16, 100), '16%')
  assert.equal(oddsPercent(1, 400000), '0.00025%')
  assert.equal(drawsSoFar(live), 7)
  const tiers = prizeTiersView(live)
  assert.equal(tiers[0].amountLabel, 'Up to 0.0005 BNB')
  assert.equal(tiers[1].amountLabel, '0.0004 BNB')
  assert.equal(tiers[0].remainingLabel, 'x3')
  assert.equal(tiers[0].won, false)
  assert.equal(tiers[4].remainingLabel, 'x96')
  assert.equal(tiers[0].oddsPercent, '16%')
  assert.equal(
    prizeTiersView(campaign({ prizes: [{ ...live.prizes[0], max_winners: 5, revealed_count: 4 }] }))[0]
      .remainingLabel,
    'x1'
  )
  assert.equal(
    prizeTiersView(campaign({ prizes: [{ ...live.prizes[0], max_winners: 5, revealed_count: 5 }] }))[0]
      .won,
    true
  )
})

test('campaign cache restores a validated campaign and ignores bad storage', () => {
  const storage = memoryStorage()
  assert.equal(readCachedCampaign(storage), null)
  writeCachedCampaign(campaign(), storage)
  assert.deepEqual(readCachedCampaign(storage), campaign())
  clearCachedCampaign(storage)
  assert.equal(readCachedCampaign(storage), null)

  const corrupt = memoryStorage({ 'shield-scratch.campaign.v1': '{' })
  assert.equal(readCachedCampaign(corrupt), null)
  const invalid = memoryStorage({
    'shield-scratch.campaign.v1': JSON.stringify({ status: 'ACTIVE' })
  })
  assert.equal(readCachedCampaign(invalid), null)
})

test('codes paginate until the collected list reaches total', async () => {
  const pages = []
  const snapshot = await getCodes(WALLET, undefined, async url => {
    const query = new URL(url).searchParams
    const page = Number(query.get('page_number'))
    pages.push(page)
    assert.equal(query.get('page_size'), '100')
    return jsonResponse({
      code: 0,
      data: {
        unlocked: false,
        total: 2,
        page_size: 100,
        page_number: page,
        list: [lockedCode({ code: `CODEPAGE${page}00000001` })]
      }
    })
  })
  assert.deepEqual(pages, [1, 2])
  assert.equal(snapshot.total, 2)
  assert.equal(snapshot.list.length, 2)
  assert.equal(snapshot.unlocked, false)

  const stopped = await getCodes(WALLET, undefined, async () =>
    jsonResponse({
      code: 0,
      data: { unlocked: true, total: 4, page_size: 100, page_number: 1, list: [] }
    })
  )
  assert.deepEqual(stopped.list, [])

  await assert.rejects(
    () =>
      getCodes(WALLET, undefined, async () =>
        jsonResponse({
          code: 0,
          data: {
            unlocked: true,
            total: 2,
            page_size: 100,
            page_number: 9,
            list: [readyCode()]
          }
        })
      ),
    /invalid response/
  )
})

test('session mapping covers empty, locked, unlocked, and expired cards', () => {
  assert.deepEqual(sessionFromCodes(null, { unlocked: false, total: 1, list: [lockedCode()] }), {
    phase: 'hidden'
  })
  assert.deepEqual(sessionFromCodes(WALLET, { unlocked: true, total: 0, list: [] }), {
    phase: 'hidden'
  })

  const locked = sessionFromCodes(WALLET, {
    unlocked: false,
    total: 4,
    list: [lockedCode(), lockedCode({ code: 'LOCKEDCODE0000002' })]
  })
  assert.equal(locked.phase, 'locked')
  if (locked.phase === 'locked') {
    assert.equal(locked.total, 4)
    assert.equal(locked.cards[0].code, 'K7QF2M9XAB3CDE4F')
    assert.equal('prize_tier' in locked.cards[0], false)
  }

  const unlocked = sessionFromCodes(WALLET, {
    unlocked: true,
    total: 2,
    list: [readyCode(), { code: 'EXPIREDCODE000001', status: 'EXPIRED', source: 'SHIELD' }]
  })
  assert.equal(unlocked.phase, 'unlocked')
  if (unlocked.phase === 'unlocked') {
    assert.equal(unlocked.cards[0].status, 'READY')
    assert.equal(unlocked.cards[1].status, 'EXPIRED')
    assert.equal('prize_tier' in unlocked.cards[0], false)
  }
})

test('scratch sends either code or all, and all loops while remaining stays above zero', async () => {
  const bodies = []
  const one = await scratchCode(WALLET, 'K7QF2M9XAB3CDE4F', undefined, async (url, options) => {
    bodies.push(JSON.parse(options.body))
    assert.equal(url, `${shieldScratchApiBase()}/scratch`)
    return jsonResponse({
      code: 0,
      data: { list: [loseCode({ code: 'K7QF2M9XAB3CDE4F', source: 'SHIELD' })], remaining: 1 }
    })
  })
  assert.deepEqual(bodies, [{ wallet_address: WALLET, code: 'K7QF2M9XAB3CDE4F' }])
  assert.equal(one.list[0].prize_tier, 'NONE')

  const allBodies = []
  const all = await scratchAll(WALLET, undefined, async (_url, options) => {
    const body = JSON.parse(options.body)
    allBodies.push(body)
    assert.equal(body.all, true)
    assert.equal('code' in body, false)
    const remaining = allBodies.length === 1 ? 1 : 0
    return jsonResponse({
      code: 0,
      data: {
        list: [loseCode({ code: `ALLCODE${allBodies.length}0000001`, source: 'SHIELD' })],
        remaining
      }
    })
  })
  assert.equal(allBodies.length, 2)
  assert.equal(all.remaining, 0)
  assert.equal(all.list.length, 2)
})
