/**
 * Community Feedback Rewards: people write to the team ("Dear Noir," on /feedback-rewards,
 * FeedbackRewards.tsx), and after each round the team picks the three most useful letters, which
 * share 0.5 ZEC. It starts as a trial of two two-week rounds. The public review of each round is
 * on /feedback-rewards/review (FeedbackReview.tsx). Security issues go to the HackenProof bug
 * bounty instead.
 *
 * Letters go to the feedback Worker (packages/web-vote, /api/feedback), whose wrangler.json keeps
 * the same schedule; the tests check that the two agree. Once a round's review is out, add it to
 * REVIEWS, then each payout once it is sent.
 */
import type { Persona, PromptId } from '../lib/feedback-letter'

/** When round 1 opens, as an ISO time with its zone */
// 00:00 UTC on Dec 9, 2026 (08:00 Beijing time)
export const FIRST_ROUND_START: string | null = '2026-12-09T00:00:00Z'
export const ROUND_DAYS = 14
export const ROUND_COUNT = 2

/** Prize pool of each round (ZEC) and its split among the top three */
export const ROUND_POOL = '0.5'
export const PRIZES = [
  { place: '1st', amount: '0.25' },
  { place: '2nd', amount: '0.15' },
  { place: '3rd', amount: '0.10' }
] as const

/** How long the winners stay posted before their ZEC goes out, for objections */
export const OBJECTION_HOURS = 48

/** The HackenProof bug bounty, where security issues are reported instead */
export const BUG_BOUNTY_URL: string | null = 'https://hackenproof.com/programs/noirwallet'

export const PERSONAS: readonly { id: Persona; label: string }[] = [
  { id: 'evm', label: 'an EVM user' },
  { id: 'zcash', label: 'a Zcash user' },
  { id: 'both', label: 'both' }
]

/** The opening lines the letter offers, in its order, and what each covers (What Counts) */
export const PROMPTS: readonly { id: PromptId; line: string; covers: string }[] = [
  { id: 'lost', line: 'I got lost when', covers: 'A screen that’s hard to read or use' },
  { id: 'wish', line: 'I wish Noir could', covers: 'An idea people would really use' },
  { id: 'confused', line: 'This text confused me', covers: 'Unclear text or a bad translation' },
  {
    id: 'slow',
    line: 'It was slow when',
    covers: 'Sync, speed, browsers, hardware wallets, dApps'
  },
  { id: 'broke', line: 'Something broke when', covers: 'A feature fails or misbehaves' }
]

/** What Counts lists the opening lines in this order, then anything else */
export const WHAT_COUNTS: readonly PromptId[] = ['broke', 'slow', 'wish', 'lost', 'confused']
export const ANYTHING_ELSE = 'Design, content, a new feature. It all counts.'

/** How the team chooses, most important first */
export const CRITERIA: readonly { name: string; about: string }[] = [
  {
    name: 'Usefulness',
    about: 'The main factor. How well your feedback fits Noir, and whether we can act on it.'
  },
  {
    name: 'Impact and creativity',
    about: 'Considered next. How much it would improve the product, and how original the idea is.'
  }
]

/** A round's public review, posted on /feedback-rewards/review after the round closes */
export type RoundReview = {
  round: number
  /** When the review went up, as an ISO time; the ZEC goes out OBJECTION_HOURS later */
  posted: string
  /** The review itself, one paragraph per entry */
  summary: readonly string[]
  /** The top three, named by a quote from their letter, never by address or contact */
  winners: readonly {
    place: 1 | 2 | 3
    quote: string
    /** The day the ZEC was sent, as 'YYYY-MM-DD'; null until then */
    paid: string | null
    /** The payout transaction on a block explorer, when it can be shown */
    tx?: string
  }[]
}

/** Every round's review, once it is posted */
export const REVIEWS: readonly RoundReview[] = []

const DAY_MS = 86_400_000

export type Round = { number: number; start: Date; end: Date }

/** The trial's rounds, back to back from the first start; none while the start is unset or invalid */
export function roundsFrom(start: string | null): Round[] {
  const first = start ? new Date(start).getTime() : Number.NaN
  if (Number.isNaN(first)) return []
  return Array.from({ length: ROUND_COUNT }, (_, index) => ({
    number: index + 1,
    start: new Date(first + index * ROUND_DAYS * DAY_MS),
    end: new Date(first + (index + 1) * ROUND_DAYS * DAY_MS)
  }))
}

/** Where the program stands: before, during or after its rounds, with the round in question */
export type ProgramState =
  | { phase: 'unscheduled' }
  | { phase: 'upcoming'; round: Round }
  | { phase: 'live'; round: Round }
  | { phase: 'over'; round: Round }

export function programState(rounds: readonly Round[], now: Date): ProgramState {
  if (rounds.length === 0) return { phase: 'unscheduled' }
  const live = rounds.find(round => round.start <= now && now < round.end)
  if (live) return { phase: 'live', round: live }
  return now < rounds[0].start
    ? { phase: 'upcoming', round: rounds[0] }
    : { phase: 'over', round: rounds[rounds.length - 1] }
}

const longDayFormat = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC'
})
const shortDayFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC'
})

/** "December 23" */
function longDay(date: Date): string {
  return longDayFormat.format(date)
}

/** "00:00 UTC" */
function utcTime(date: Date): string {
  const hours = String(date.getUTCHours()).padStart(2, '0')
  const minutes = String(date.getUTCMinutes()).padStart(2, '0')
  return `${hours}:${minutes} UTC`
}

/** "December 23, 00:00 UTC" */
export function longMoment(date: Date): string {
  return `${longDay(date)}, ${utcTime(date)}`
}

/** "Win up to 0.25 ZEC. The best three letters share 0.5 ZEC." */
export function prizeLine(): string {
  return `Win up to ${PRIZES[0].amount} ZEC. The best three letters share ${ROUND_POOL} ZEC.`
}

/** The hero's last sentence: when the round closes, or when letters open */
export function roundLine(state: ProgramState): string {
  switch (state.phase) {
    case 'unscheduled':
      return 'Round dates are coming soon.'
    case 'upcoming':
      return `Round ${state.round.number} opens ${longMoment(state.round.start)}.`
    case 'live':
      return `Round ${state.round.number} closes ${longMoment(state.round.end)}.`
    case 'over':
      return `The trial ended ${longMoment(state.round.end)}.`
  }
}

/** "Round 1 runs December 9 to December 23. Round 2 runs … Both change over at 00:00 UTC." */
export function scheduleLine(rounds: readonly Round[]): string {
  if (rounds.length === 0) return 'Round dates are coming soon.'
  const runs = rounds.map(
    round => `Round ${round.number} runs ${longDay(round.start)} to ${longDay(round.end)}.`
  )
  const time = utcTime(rounds[0].start)
  const changeover =
    rounds.length === 1
      ? `It opens and closes at ${time}.`
      : `${rounds.length === 2 ? 'Both' : 'They'} change over at ${time}.`
  return [...runs, changeover].join(' ')
}

/** The postmark on a sent letter: "Round 1", "Dec 9", "to 23" (or "to Jan 6" across months) */
export function postmark(round: Round): [string, string, string] {
  const sameMonth = round.start.getUTCMonth() === round.end.getUTCMonth()
  return [
    `Round ${round.number}`,
    shortDayFormat.format(round.start),
    `to ${sameMonth ? round.end.getUTCDate() : shortDayFormat.format(round.end)}`
  ]
}

/** Where a round's public review stands */
export type ReviewPhase = 'upcoming' | 'open' | 'in-review' | 'posted' | 'paid'

export function reviewPhase(round: Round, review: RoundReview | undefined, now: Date): ReviewPhase {
  if (now < round.start) return 'upcoming'
  if (now < round.end) return 'open'
  if (!review) return 'in-review'
  return review.winners.length > 0 && review.winners.every(winner => winner.paid !== null)
    ? 'paid'
    : 'posted'
}

export const REVIEW_TAGS: Record<ReviewPhase, string> = {
  upcoming: 'Not started',
  open: 'To be held',
  'in-review': 'In review',
  posted: 'Posted',
  paid: 'Paid'
}

/** The line under a round's review card */
export function reviewNote(round: Round, review: RoundReview | undefined, now: Date): string {
  const phase = reviewPhase(round, review, now)
  if (phase === 'upcoming') {
    return `Round ${round.number} runs ${longDay(round.start)} to ${longDay(round.end)}. Letters sent then count toward it.`
  }
  if (phase === 'open') {
    return `Round ${round.number} closes ${longMoment(round.end)}. After that, we’ll post our public review of all feedback here, along with the winners.`
  }
  if (phase === 'paid') return 'All three prizes are paid. Thank you to everyone who wrote to us.'
  if (review === undefined) {
    return `Round ${round.number} closed ${longMoment(round.end)}. We’re reading every letter now, and will post our review and the winners here.`
  }
  const payout = new Date(Date.parse(review.posted) + OBJECTION_HOURS * 3_600_000)
  return now < payout
    ? `Objections are open until ${longMoment(payout)}. Then we send the ZEC to the winners’ addresses.`
    : 'The objection period is over. The ZEC is on its way to the winners.'
}

/** "Dec 27" from '2026-12-27' */
export function payoutDay(paid: string): string {
  return shortDayFormat.format(new Date(`${paid}T00:00:00Z`))
}
