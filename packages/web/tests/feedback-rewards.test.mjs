import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BUG_BOUNTY_URL,
  EXAMPLE,
  FIRST_ROUND_START,
  LEADERBOARD,
  PAST_WINNERS,
  PRIZES,
  ROUND_COUNT,
  ROUND_POOL,
  byRank,
  countdownTarget,
  payoutDay,
  programState,
  roundSpan,
  roundStatus,
  roundsFrom,
  submitNote,
  timeLeft,
  totalPoints
} from '../src/home/feedbackProgram.ts'

const START = '2026-12-01T16:00:00Z'

test('the configured first round start, once set, is a valid time', () => {
  if (FIRST_ROUND_START !== null) {
    assert.equal(roundsFrom(FIRST_ROUND_START).length, ROUND_COUNT)
  }
})

// A link without its scheme would turn into a path on this site
test('the configured links, once set, are full https addresses', () => {
  for (const url of [BUG_BOUNTY_URL, LEADERBOARD.href]) {
    if (url !== null) assert.equal(new URL(url).protocol, 'https:')
  }
})

test('rounds run back to back for two weeks each', () => {
  const rounds = roundsFrom(START)
  assert.deepEqual(
    rounds.map(round => [round.number, round.start.toISOString(), round.end.toISOString()]),
    [
      [1, '2026-12-01T16:00:00.000Z', '2026-12-15T16:00:00.000Z'],
      [2, '2026-12-15T16:00:00.000Z', '2026-12-29T16:00:00.000Z']
    ]
  )
  assert.equal(roundSpan(rounds[0]), 'Dec 1, 16:00 – Dec 15, 16:00 UTC')
})

test('no start, or an invalid one, means no rounds yet', () => {
  assert.deepEqual(roundsFrom(null), [])
  assert.deepEqual(roundsFrom('soon'), [])
  const state = programState([], new Date(START))
  assert.deepEqual(state, { phase: 'unscheduled' })
  assert.equal(roundStatus(state).tag, 'Coming soon')
  assert.equal(countdownTarget(state), null)
})

test('the program moves from upcoming through both rounds to over', () => {
  const rounds = roundsFrom(START)
  const at = iso => programState(rounds, new Date(iso))
  assert.equal(at('2026-12-01T15:59:59Z').phase, 'upcoming')
  assert.equal(at('2026-12-01T15:59:59Z').round.number, 1)
  assert.equal(at(START).phase, 'live')
  assert.equal(at(START).round.number, 1)
  assert.equal(at('2026-12-15T16:00:00Z').round.number, 2)
  assert.equal(at('2026-12-29T15:59:59Z').round.number, 2)
  // Once the trial is over, the Current Round card keeps showing the last round
  assert.equal(at('2026-12-29T16:00:00Z').phase, 'over')
  assert.equal(at('2026-12-29T16:00:00Z').round.number, 2)
})

test('the Current Round card counts down to the start, then to the end', () => {
  const rounds = roundsFrom(START)
  const before = programState(rounds, new Date('2026-11-30T14:58:30Z'))
  assert.deepEqual(roundStatus(before), {
    tag: 'Upcoming',
    note: 'Not open yet. Feedback starts counting when Round 1 opens.'
  })
  const start = countdownTarget(before)
  assert.equal(start?.label, 'Starts in')
  assert.deepEqual(timeLeft(start.at, new Date('2026-11-30T14:58:30Z')), {
    days: 1,
    hours: 1,
    minutes: 1,
    seconds: 30
  })

  const live = programState(rounds, new Date('2026-12-10T00:00:00Z'))
  assert.equal(roundStatus(live).tag, 'Live')
  assert.equal(countdownTarget(live)?.label, 'Ends in')
  assert.equal(countdownTarget(live)?.at.toISOString(), '2026-12-15T16:00:00.000Z')

  const over = programState(rounds, new Date('2027-01-05T00:00:00Z'))
  assert.equal(roundStatus(over).tag, 'Ended')
  assert.equal(countdownTarget(over), null)
})

test('the countdown stops at zero', () => {
  assert.deepEqual(timeLeft(new Date(START), new Date('2026-12-02T00:00:00Z')), {
    days: 0,
    hours: 0,
    minutes: 0,
    seconds: 0
  })
})

test('the note under the chat button says when feedback counts', () => {
  const rounds = roundsFrom(START)
  const at = iso => submitNote(programState(rounds, new Date(iso)))
  assert.equal(submitNote({ phase: 'unscheduled' }), 'Feedback starts counting when Round 1 opens.')
  assert.equal(
    at('2026-11-30T00:00:00Z'),
    'Feedback starts counting when Round 1 opens on Dec 1, 16:00 UTC.'
  )
  assert.equal(at('2026-12-20T00:00:00Z'), null)
  assert.equal(
    at('2027-01-05T00:00:00Z'),
    'The trial has ended, so new feedback no longer counts toward a round.'
  )
})

test('the prizes add up to the round pool', () => {
  const cents = PRIZES.reduce((sum, prize) => sum + Math.round(Number(prize.amount) * 100), 0)
  assert.equal(cents, Math.round(Number(ROUND_POOL) * 100))
})

test('past winners name a real round and place once, and their payouts are well formed', () => {
  const seen = new Set()
  for (const winner of PAST_WINNERS) {
    assert.ok(winner.round >= 1 && winner.round <= ROUND_COUNT, `round ${winner.round}`)
    assert.ok([1, 2, 3].includes(winner.place), `place ${winner.place}`)
    const key = `${winner.round}-${winner.place}`
    assert.ok(!seen.has(key), `round ${winner.round}, place ${winner.place} is listed twice`)
    seen.add(key)
    if (winner.paid !== null) assert.match(winner.paid, /^\d{4}-\d{2}-\d{2}$/)
    if (winner.tx !== undefined) assert.equal(new URL(winner.tx).protocol, 'https:')
  }
  assert.equal(payoutDay('2026-12-27'), 'Dec 27')
})

test('the ranking example matches the rules', () => {
  assert.deepEqual(
    EXAMPLE.map(entrant => totalPoints(entrant.counts)),
    [25, 25, 25, 23]
  )
  assert.deepEqual(
    [...EXAMPLE]
      .reverse()
      .sort(byRank)
      .map(entrant => entrant.user),
    ['A', 'B', 'C', 'D']
  )
})
