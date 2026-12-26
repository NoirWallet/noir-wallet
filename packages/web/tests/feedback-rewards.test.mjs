import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  BUG_BOUNTY_URL,
  FIRST_ROUND_START,
  PRIZES,
  PROMPTS,
  REVIEWS,
  ROUND_COUNT,
  ROUND_DAYS,
  ROUND_POOL,
  changeoverLine,
  entryRound,
  longMoment,
  payoutDay,
  programState,
  reviewNote,
  reviewPhase,
  roundDates,
  roundLine,
  roundsFrom
} from '../src/home/feedbackProgram.ts'
import {
  LETTER_LIMITS,
  LetterError,
  PREVIEW_SUFFIX,
  TEST_ROUND,
  contactOf,
  feedbackApi,
  isPreviewHost,
  letterPayload,
  letterProblems,
  sendLetter,
  turnstileSiteKey,
  withScheme
} from '../src/lib/feedback-letter.ts'
import {
  LETTER_LIMITS as WORKER_LIMITS,
  PROMPTS as WORKER_PROMPTS,
  TEST_ROUND as WORKER_TEST_ROUND
} from '../../web-vote/src/feedback-api.ts'

const rounds = roundsFrom(FIRST_ROUND_START)

// A unified address made for the tests, with a valid checksum (nobody holds its keys)
const UNIFIED =
  'u1quk9za5mcrjs5t650x0v86qdxfthegwxavgr2knl5ny7uyectkp20n83zcakppd2el6pj0nr3zka9acug9nghvx4lg05g6vwkvc2q7gz'

test('the site and the feedback Worker keep the same schedule and limits', () => {
  const worker = JSON.parse(readFileSync(new URL('../../web-vote/wrangler.json', import.meta.url)))
  for (const vars of [worker.vars, worker.env.local.vars]) {
    assert.equal(vars.FEEDBACK_FIRST_ROUND_START, FIRST_ROUND_START)
    assert.equal(Number(vars.FEEDBACK_ROUND_DAYS), ROUND_DAYS)
    assert.equal(Number(vars.FEEDBACK_ROUND_COUNT), ROUND_COUNT)
  }
  assert.deepEqual(LETTER_LIMITS, WORKER_LIMITS)
  assert.equal(worker.vars.FEEDBACK_PREVIEW_SUFFIX, PREVIEW_SUFFIX)
  assert.equal(TEST_ROUND, WORKER_TEST_ROUND)
  assert.deepEqual(
    PROMPTS.map(prompt => prompt.id),
    [...WORKER_PROMPTS]
  )
})

test('the form and the Worker check addresses with the same code', () => {
  const site = readFileSync(new URL('../src/lib/zcash-address.ts', import.meta.url), 'utf8')
  const worker = readFileSync(
    new URL('../../web-vote/src/zcash-address.ts', import.meta.url),
    'utf8'
  )
  assert.equal(site, worker)
})

test('six rounds run back to back for two weeks each', () => {
  assert.deepEqual(
    rounds.map(round => [round.number, round.start.toISOString(), round.end.toISOString()]),
    [
      [1, '2026-12-21T00:00:00.000Z', '2027-01-04T00:00:00.000Z'],
      [2, '2027-01-04T00:00:00.000Z', '2027-01-18T00:00:00.000Z'],
      [3, '2027-01-18T00:00:00.000Z', '2027-02-01T00:00:00.000Z'],
      [4, '2027-02-01T00:00:00.000Z', '2027-02-15T00:00:00.000Z'],
      [5, '2027-02-15T00:00:00.000Z', '2027-03-01T00:00:00.000Z'],
      [6, '2027-03-01T00:00:00.000Z', '2027-03-15T00:00:00.000Z']
    ]
  )
  assert.deepEqual(roundsFrom(null), [])
  assert.deepEqual(roundsFrom('soon'), [])
})

test('the hero says when the round closes, or when letters open', () => {
  const at = iso => roundLine(programState(rounds, new Date(iso)))
  assert.equal(at('2026-12-20T12:00:00Z'), 'Round 1 opens December 21, 2026, 00:00 UTC.')
  assert.equal(at('2026-12-21T00:00:00Z'), 'Round 1 closes January 4, 2027, 00:00 UTC.')
  assert.equal(at('2027-01-04T00:00:00Z'), 'Round 2 closes January 18, 2027, 00:00 UTC.')
  assert.equal(at('2027-03-14T23:59:00Z'), 'Round 6 closes March 15, 2027, 00:00 UTC.')
  assert.equal(at('2027-03-15T00:00:00Z'), 'The last round closed March 15, 2027, 00:00 UTC.')
  assert.equal(roundLine(programState([], new Date())), 'Round dates are coming soon.')
  assert.equal(longMoment(new Date('2027-01-04T00:00:00Z')), 'January 4, 2027, 00:00 UTC')
})

test('the small print and the sent letter follow the schedule', () => {
  assert.equal(changeoverLine(rounds), 'Rounds open and close at 00:00 UTC.')
  assert.equal(changeoverLine([]), 'Round dates are coming soon.')
  assert.equal(roundDates(rounds[0]), 'Dec 21 – Jan 4')
  assert.equal(roundDates(rounds[5]), 'Mar 1 – Mar 15')
})

test('the envelope on the other pages shows while a round is open, once per round after a close', () => {
  const at = (iso, closedIn = null) => entryRound(rounds, new Date(iso), closedIn)
  assert.equal(at('2026-12-20T23:59:00Z'), null)
  assert.equal(at('2026-12-21T00:00:00Z'), 1)
  assert.equal(at('2026-12-25T00:00:00Z', 1), null)
  // The next round brings it back
  assert.equal(at('2027-01-04T00:00:00Z', 1), 2)
  assert.equal(at('2027-03-14T23:59:00Z'), 6)
  assert.equal(at('2027-03-15T00:00:00Z'), null)
  assert.equal(entryRound([], new Date(), null), null)
})

test('a round’s review is to be held while it is open, then in review until it is posted', () => {
  const at = iso => new Date(iso)
  assert.equal(reviewPhase(rounds[1], undefined, at('2026-12-22T00:00:00Z')), 'upcoming')
  assert.equal(reviewPhase(rounds[0], undefined, at('2026-12-22T00:00:00Z')), 'open')
  assert.equal(
    reviewNote(rounds[0], undefined, at('2026-12-22T00:00:00Z')),
    'Round 1 closes January 4, 2027, 00:00 UTC. After that, we’ll post our public review of all feedback here, along with the winners.'
  )
  assert.equal(reviewPhase(rounds[0], undefined, at('2027-01-05T00:00:00Z')), 'in-review')
  const review = {
    round: 1,
    posted: '2027-01-07T12:00:00Z',
    summary: ['We heard a lot about sync.'],
    winners: [
      { place: 1, quote: 'I got lost when…', paid: null },
      { place: 2, quote: 'It was slow when…', paid: null },
      { place: 3, quote: 'I wish Noir could…', paid: null }
    ]
  }
  assert.equal(reviewPhase(rounds[0], review, at('2027-01-08T00:00:00Z')), 'posted')
  assert.equal(
    reviewNote(rounds[0], review, at('2027-01-08T00:00:00Z')),
    'Objections are open until January 9, 2027, 12:00 UTC. Then we send the ZEC to the winners’ addresses.'
  )
  const paid = {
    ...review,
    winners: review.winners.map(winner => ({ ...winner, paid: '2027-01-09' }))
  }
  assert.equal(reviewPhase(rounds[0], paid, at('2027-01-10T00:00:00Z')), 'paid')
  assert.equal(payoutDay('2027-01-09'), 'Jan 9')
})

test('posted reviews name a real round, each place once, and well-formed payouts', () => {
  for (const review of REVIEWS) {
    assert.ok(review.round >= 1 && review.round <= ROUND_COUNT, `round ${review.round}`)
    assert.ok(!Number.isNaN(Date.parse(review.posted)), review.posted)
    assert.deepEqual(
      review.winners.map(winner => winner.place).sort(),
      [...new Set(review.winners.map(winner => winner.place))].sort()
    )
    for (const winner of review.winners) {
      assert.ok([1, 2, 3].includes(winner.place))
      if (winner.paid !== null) assert.match(winner.paid, /^\d{4}-\d{2}-\d{2}$/)
      if (winner.tx !== undefined) assert.equal(new URL(winner.tx).protocol, 'https:')
    }
  }
})

test('the prizes add up to the round pool, and the links are full https addresses', () => {
  const cents = PRIZES.reduce((sum, prize) => sum + Math.round(Number(prize.amount) * 100), 0)
  assert.equal(cents, Math.round(Number(ROUND_POOL) * 100))
  if (BUG_BOUNTY_URL !== null) assert.equal(new URL(BUG_BOUNTY_URL).protocol, 'https:')
})

const DRAFT = {
  persona: 'evm',
  prompts: ['slow'],
  letter: 'It was slow when I opened the wallet after a week away.',
  link: '',
  address: UNIFIED,
  contact: '',
  subject: ''
}

test('a letter is checked before it goes, with a message for each field', () => {
  assert.deepEqual(letterProblems(DRAFT), {})
  const problems = letterProblems({
    ...DRAFT,
    letter: 'Too short',
    link: 'javascript:alert(1)',
    address: 't1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU',
    contact: 'x'.repeat(201)
  })
  assert.deepEqual(Object.keys(problems).sort(), ['address', 'contact', 'letter', 'link'])
  assert.match(problems.address, /transparent/)
  assert.match(problems.letter, /at least 30 characters/)
  assert.equal(letterProblems({ ...DRAFT, letter: '' }).letter, 'Write your letter first.')
  assert.match(letterProblems({ ...DRAFT, address: '' }).address, /Add the shielded ZEC address/)
  assert.match(letterProblems({ ...DRAFT, address: 'tu1exampleaddress' }).address, /Quantum-Safe/)
  assert.match(letterProblems({ ...DRAFT, address: 'tutest1exampleaddress' }).address, /testnet/)
  assert.match(letterProblems({ ...DRAFT, address: 'zs1exampleaddress' }).address, /NU8/)
  assert.match(letterProblems({ ...DRAFT, address: 'zu1exampleaddress' }).address, /zu1/)
  assert.match(letterProblems({ ...DRAFT, address: '0xexampleaddress' }).address, /EVM/)
  assert.match(letterProblems({ ...DRAFT, address: UNIFIED.slice(0, -1) }).address, /typos/)
  assert.deepEqual(letterProblems({ ...DRAFT, link: 'docs.google.com/document/d/1' }), {})
})

test('a contact says whether it is on X or Telegram, or is an email address', () => {
  for (const [typed, sent] of [
    ['X-noir_fan', 'X-noir_fan'],
    ['x: @noir_fan', 'X-noir_fan'],
    ['Twitter noir_fan', 'X-noir_fan'],
    ['https://x.com/noir_fan', 'X-noir_fan'],
    ['https://x.com/noir_fan?s=21', 'X-noir_fan'],
    ['x.com/noir_fan/?t=abc', 'X-noir_fan'],
    ['TG-noir_fan', 'TG-noir_fan'],
    ['tg@noir_fan', 'TG-noir_fan'],
    ['Telegram：@noir_fan', 'TG-noir_fan'],
    ['t.me/noir_fan', 'TG-noir_fan'],
    ['https://t.me/noir_fan?start=1', 'TG-noir_fan'],
    ['fan@example.com', 'fan@example.com'],
    ['X-noir_fan, TG-fan_noir', 'X-noir_fan, TG-fan_noir'],
    // Leaving it out is fine
    ['  ', '']
  ]) {
    assert.equal(contactOf(typed), sent, typed)
    assert.equal(letterProblems({ ...DRAFT, contact: typed }).contact, undefined, typed)
    assert.equal(letterPayload({ ...DRAFT, contact: typed }, null).contact, sent, typed)
  }
  // Nobody could tell where these belong
  for (const typed of [
    '@noir_fan',
    'noir_fan',
    'xavier',
    'X-',
    'X-noir_fan?',
    'https://x.com/noir_fan/status/123',
    'X-noir_fan, @fan_noir'
  ]) {
    assert.equal(contactOf(typed), null, typed)
    assert.match(letterProblems({ ...DRAFT, contact: typed }).contact, /X-name or TG-name/, typed)
  }
  const long = Array.from({ length: 30 }, (_, index) => `X-noir_fan_${index}`).join(', ')
  assert.match(letterProblems({ ...DRAFT, contact: long }).contact, /under 200 characters/)
})

test('links get https:// when typed without it, and stray control characters are dropped', () => {
  assert.equal(withScheme(' docs.google.com/document/d/1 '), 'https://docs.google.com/document/d/1')
  assert.equal(withScheme('http://example.com'), 'http://example.com')
  assert.equal(withScheme(''), '')
  assert.deepEqual(
    letterPayload(
      {
        ...DRAFT,
        letter: ' It was slow\r\nwhen I synced.\u000b ',
        link: 'github.com/x/y',
        contact: 'a\nb '
      },
      'token'
    ),
    {
      persona: 'evm',
      prompts: ['slow'],
      letter: 'It was slow\nwhen I synced.',
      link: 'https://github.com/x/y',
      address: UNIFIED,
      contact: 'a b',
      subject: '',
      turnstileToken: 'token'
    }
  )
  assert.equal('turnstileToken' in letterPayload(DRAFT, null), false)
})

function answer(status, body) {
  return async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

test('sending a letter returns its round, and nothing about how many letters there are', async () => {
  let sent
  const receipt = await sendLetter(letterPayload(DRAFT, null), undefined, async (url, init) => {
    sent = { url, init }
    return new Response(JSON.stringify({ ok: true, round: 1 }), { status: 200 })
  })
  assert.deepEqual(receipt, { round: 1 })
  assert.equal(sent.url, '/api/feedback')
  assert.equal(sent.init.method, 'POST')
  assert.deepEqual(JSON.parse(sent.init.body), letterPayload(DRAFT, null))
  // A preview's test letter comes back as TEST_ROUND
  assert.deepEqual(
    await sendLetter(letterPayload(DRAFT, null), undefined, answer(200, { ok: true, round: 0 })),
    { round: TEST_ROUND }
  )
})

test('the Worker’s refusals become messages for the writer, on the right field', async () => {
  const fail = async (fetcher, field, message) => {
    await assert.rejects(sendLetter(letterPayload(DRAFT, null), undefined, fetcher), error => {
      assert.ok(error instanceof LetterError)
      assert.equal(error.field, field)
      assert.match(error.message, message)
      return true
    })
  }
  await fail(answer(400, { error: 'INVALID_ADDRESS' }), 'address', /shielded ZEC address/)
  await fail(answer(400, { error: 'INVALID_LETTER' }), 'letter', /30 to 5,000 characters/)
  await fail(answer(429, { error: 'RATE_LIMITED' }), null, /in an hour/)
  await fail(answer(403, { error: 'TURNSTILE_FAILED' }), null, /a person sent this/)
  await fail(answer(409, { error: 'CLOSED' }), null, /closed/)
  await fail(answer(503, { error: 'FEEDBACK_UNAVAILABLE' }), null, /try again in a moment/)
  await fail(answer(200, { ok: true }), null, /try again in a moment/)
  await fail(
    async () => {
      throw new TypeError('offline')
    },
    null,
    /try again in a moment/
  )
})

test('the form asks the Worker whether Turnstile is on, and goes without it when it can’t tell', async () => {
  assert.equal(await turnstileSiteKey(undefined, answer(200, { turnstile: '0x4AAA' })), '0x4AAA')
  assert.equal(await turnstileSiteKey(undefined, answer(200, { turnstile: null })), null)
  assert.equal(await turnstileSiteKey(undefined, answer(404, { error: 'NOT_FOUND' })), null)
  assert.equal(
    await turnstileSiteKey(undefined, async () => {
      throw new TypeError('offline')
    }),
    null
  )
})

test('the live site and the dev server use their own /api; branch previews use the live one', () => {
  assert.equal(feedbackApi('/api/feedback', 'www.zknoir.com'), '/api/feedback')
  assert.equal(feedbackApi('/api/feedback', 'zknoir.com'), '/api/feedback')
  assert.equal(feedbackApi('/api/feedback/config', 'localhost'), '/api/feedback/config')
  assert.equal(
    feedbackApi('/api/feedback', 'fix-feedback-rewards-dates.noir-wallet.pages.dev'),
    'https://www.zknoir.com/api/feedback'
  )
  // Outside a browser (the tests) the address stays relative
  assert.equal(feedbackApi('/api/feedback'), '/api/feedback')
})

test('only branch previews send test letters', () => {
  assert.equal(isPreviewHost('fix-feedback-rewards-dates.noir-wallet.pages.dev'), true)
  assert.equal(isPreviewHost('91375c76.noir-wallet.pages.dev'), true)
  for (const host of [
    'www.zknoir.com',
    'zknoir.com',
    'localhost',
    'noir-wallet.pages.dev',
    'evil-noir-wallet.pages.dev',
    'noir-wallet.pages.dev.example.com',
    ''
  ]) {
    assert.equal(isPreviewHost(host), false, host)
  }
  // Outside a browser (the tests) the page is not a preview
  assert.equal(isPreviewHost(), false)
})
