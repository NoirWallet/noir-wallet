/**
 * The letters of the feedback program (the site's /feedback-rewards page):
 * - POST /api/feedback takes a letter while a round is open.
 * - GET /api/feedback/config tells the form whether to show Cloudflare Turnstile.
 * - GET /api/feedback/export hands the team every letter as CSV (or JSON), behind a bearer token.
 *
 * Nothing public says how many letters have come in: not the page, and not these answers.
 */
import { readJsonBody, RequestError } from './http'
import { verifyTurnstile } from './turnstile'
import { checkShieldedAddress } from './zcash-address'

export const FEEDBACK_PATH = '/api/feedback'
const CONFIG_PATH = `${FEEDBACK_PATH}/config`
const EXPORT_PATH = `${FEEDBACK_PATH}/export`
const MAX_BODY_BYTES = 64 * 1024

/**
 * What a letter may hold, in characters. The site's form checks the same limits
 * (packages/web/src/lib/feedback-letter.ts), and the site's tests compare them.
 */
export const LETTER_LIMITS = { letterMin: 30, letterMax: 5000, link: 500, contact: 200 } as const
export const PERSONAS = ['evm', 'zcash', 'both'] as const
/** The opening lines the form offers, such as "I got lost when…" */
export const PROMPTS = ['lost', 'wish', 'confused', 'slow', 'broke'] as const

export type Persona = (typeof PERSONAS)[number]
export type Prompt = (typeof PROMPTS)[number]

export interface LetterEntry {
  persona: Persona | null
  /** The opening lines the writer picked, in order */
  prompts: Prompt[]
  letter: string
  link: string | null
  /** Where a prize goes: a shielded ZEC address */
  address: string
  contact: string | null
}

export interface StoredLetter extends LetterEntry {
  round: number
  /** The letter's place in its round, from 1: the team's reference, never shown to the writer */
  number: number
  createdAt: number
  /** A short hash of the sender's IP address, to spot one sender behind several addresses */
  sender: string
}

export type SubmitOutcome = { ok: true } | { ok: false; reason: 'rate-limited' | 'round-full' }

export interface FeedbackRepository {
  submit(
    entry: LetterEntry,
    round: number,
    ip: string,
    now: number
  ): SubmitOutcome | Promise<SubmitOutcome>
  letters(round: number | null): StoredLetter[] | Promise<StoredLetter[]>
}

export interface Schedule {
  firstStart: number
  roundMs: number
  count: number
}

/** The rounds' timing, from the Worker's vars. The site keeps the same in feedbackProgram.ts. */
export function scheduleFrom(
  start: string | undefined,
  days: string | undefined,
  count: string | undefined
): Schedule {
  const firstStart = Date.parse(start ?? '')
  const roundDays = Number(days)
  const rounds = Number(count)
  if (
    Number.isNaN(firstStart) ||
    !Number.isInteger(roundDays) ||
    roundDays < 1 ||
    !Number.isInteger(rounds) ||
    rounds < 1
  ) {
    throw new Error('The feedback schedule is not configured')
  }
  return { firstStart, roundMs: roundDays * 86_400_000, count: rounds }
}

export type RoundAt = { status: 'open'; round: number } | { status: 'not-open' | 'closed' }

/**
 * The round that test letters from the site's branch previews are kept in. It is never judged,
 * and the export only gives it with round=0, or with no round.
 */
export const TEST_ROUND = 0

export function roundAt(schedule: Schedule, now: number): RoundAt {
  if (now < schedule.firstStart) return { status: 'not-open' }
  const index = Math.floor((now - schedule.firstStart) / schedule.roundMs)
  return index < schedule.count ? { status: 'open', round: index + 1 } : { status: 'closed' }
}

export interface FeedbackSettings {
  allowedOrigins: readonly string[]
  /**
   * The host suffix of the site's branch previews, such as '.noir-wallet.pages.dev': their pages
   * (https only) may use these endpoints too. Null turns that off.
   */
  previewSuffix?: string | null
  schedule: Schedule
  /** The export's bearer token; without one there is no export */
  exportToken: string | null
  /** Cloudflare Turnstile, on when both of its keys are set */
  turnstile: { siteKey: string; secret: string } | null
  /** Checks a Turnstile token (the tests pass their own) */
  verifyTurnstile?: typeof verifyTurnstile
  now?: () => number
}

export async function handleFeedbackRequest(
  request: Request,
  repository: FeedbackRepository,
  settings: FeedbackSettings
): Promise<Response> {
  const origin = request.headers.get('origin')
  const site = origin !== null && settings.allowedOrigins.includes(origin)
  // The site's branch previews send test letters (TEST_ROUND)
  const preview =
    origin !== null && !site && isPreviewOrigin(origin, settings.previewSuffix ?? null)
  const allowed = site || preview
  const headers = new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    vary: 'Origin'
  })
  if (allowed) {
    headers.set('access-control-allow-origin', origin)
    headers.set('access-control-allow-methods', 'GET, POST, OPTIONS')
    headers.set('access-control-allow-headers', 'Content-Type')
  }
  const fail = (status: number, error: string) => Response.json({ error }, { status, headers })

  const url = new URL(request.url)
  const method =
    url.pathname === FEEDBACK_PATH
      ? 'POST'
      : url.pathname === CONFIG_PATH || url.pathname === EXPORT_PATH
        ? 'GET'
        : null
  if (method === null) return fail(404, 'NOT_FOUND')
  // Pages on other sites can't send letters or read the answers
  if ((origin !== null && !allowed) || (request.method !== 'GET' && !allowed)) {
    return fail(403, 'ORIGIN_NOT_ALLOWED')
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== method) {
    headers.set('allow', `${method}, OPTIONS`)
    return fail(405, 'METHOD_NOT_ALLOWED')
  }

  try {
    if (url.pathname === CONFIG_PATH) {
      // Not cached, so turning Turnstile on reaches every form at its next load
      return Response.json({ turnstile: settings.turnstile?.siteKey ?? null }, { headers })
    }
    if (url.pathname === EXPORT_PATH) {
      if (settings.exportToken === null) return fail(404, 'NOT_FOUND')
      const bearer = /^Bearer (.+)$/i.exec(request.headers.get('authorization') ?? '')
      if (!bearer || !(await sameSecret(bearer[1], settings.exportToken))) {
        headers.set('www-authenticate', 'Bearer')
        return fail(401, 'UNAUTHORIZED')
      }
      return await exportLetters(url, repository, settings.schedule, headers, fail)
    }

    const now = (settings.now ?? Date.now)()
    // A test letter from a preview is taken at any time, and kept apart from the rounds
    const at: RoundAt = preview
      ? { status: 'open', round: TEST_ROUND }
      : roundAt(settings.schedule, now)
    if (at.status !== 'open') return fail(409, at.status === 'not-open' ? 'NOT_OPEN' : 'CLOSED')
    const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (type !== 'application/json') return fail(415, 'JSON_REQUIRED')
    const { entry, honeypot, token } = parseLetter(await readJsonBody(request, MAX_BODY_BYTES))
    // The form's hidden field is only ever filled in by scripts
    if (honeypot) return fail(400, 'INVALID_REQUEST')
    const ip = request.headers.get('cf-connecting-ip') ?? ''
    if (settings.turnstile) {
      const verify = settings.verifyTurnstile ?? verifyTurnstile
      if (token === null || !(await verify(settings.turnstile.secret, token, ip))) {
        return fail(403, 'TURNSTILE_FAILED')
      }
    }
    const outcome = await repository.submit(entry, at.round, ip, now)
    if (!outcome.ok) {
      if (outcome.reason === 'round-full') return fail(503, 'ROUND_FULL')
      headers.set('retry-after', '3600')
      return fail(429, 'RATE_LIMITED')
    }
    return Response.json({ ok: true, round: at.round }, { headers })
  } catch (error) {
    if (error instanceof RequestError) return fail(error.status, error.code)
    headers.set('retry-after', '5')
    return fail(503, 'FEEDBACK_UNAVAILABLE')
  }
}

/** A branch preview of the site, such as https://my-branch.noir-wallet.pages.dev */
function isPreviewOrigin(origin: string, suffix: string | null): boolean {
  if (!suffix) return false
  try {
    const url = new URL(origin)
    return (
      url.protocol === 'https:' &&
      url.port === '' &&
      url.origin === origin &&
      url.hostname.endsWith(suffix) &&
      url.hostname.length > suffix.length
    )
  } catch {
    return false
  }
}

const LETTER_KEYS = new Set([
  'persona',
  'prompts',
  'letter',
  'link',
  'address',
  'contact',
  // The hidden field (honeypot)
  'subject',
  'turnstileToken'
])
// Control characters other than tabs and line breaks
const LETTER_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const LINE_CONTROL = /[\u0000-\u001f\u007f]/

function characters(text: string): number {
  return [...text].length
}

function parseLetter(payload: unknown): {
  entry: LetterEntry
  honeypot: boolean
  token: string | null
} {
  const invalid = () => new RequestError(400, 'INVALID_REQUEST')
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw invalid()
  const body = payload as Record<string, unknown>
  if (Object.keys(body).some(key => !LETTER_KEYS.has(key))) throw invalid()
  const text = (key: string): string => {
    const value = body[key]
    if (value === undefined || value === null) return ''
    if (typeof value !== 'string') throw invalid()
    return value.trim()
  }

  const persona = text('persona')
  if (persona !== '' && !PERSONAS.some(value => value === persona)) throw invalid()
  const prompts = body.prompts ?? []
  if (
    !Array.isArray(prompts) ||
    prompts.some(prompt => !PROMPTS.some(value => value === prompt)) ||
    new Set(prompts).size !== prompts.length
  ) {
    throw invalid()
  }

  if (typeof body.letter !== 'string') throw new RequestError(400, 'INVALID_LETTER')
  const letter = body.letter.replace(/\r\n?/g, '\n').trim()
  const length = characters(letter)
  if (
    length < LETTER_LIMITS.letterMin ||
    length > LETTER_LIMITS.letterMax ||
    LETTER_CONTROL.test(letter)
  ) {
    throw new RequestError(400, 'INVALID_LETTER')
  }

  const link = text('link')
  if (link !== '' && !isWebLink(link)) throw new RequestError(400, 'INVALID_LINK')

  const address = checkShieldedAddress(typeof body.address === 'string' ? body.address : '')
  if (!address.ok) throw new RequestError(400, 'INVALID_ADDRESS')

  const contact = text('contact')
  if (characters(contact) > LETTER_LIMITS.contact || LINE_CONTROL.test(contact)) {
    throw new RequestError(400, 'INVALID_CONTACT')
  }

  const token = text('turnstileToken')
  if (token.length > 2048) throw invalid()

  return {
    entry: {
      persona: persona === '' ? null : (persona as Persona),
      prompts: prompts as Prompt[],
      letter,
      link: link || null,
      address: address.address,
      contact: contact || null
    },
    honeypot: text('subject') !== '',
    token: token || null
  }
}

function isWebLink(text: string): boolean {
  if (characters(text) > LETTER_LIMITS.link || LINE_CONTROL.test(text)) return false
  try {
    const url = new URL(text)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.')
  } catch {
    return false
  }
}

/** Compares two secrets without leaking how much of them matched through timing */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder()
  const [left, right] = await Promise.all(
    [given, expected].map(async value => {
      return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
    })
  )
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index]
  return difference === 0
}

async function exportLetters(
  url: URL,
  repository: FeedbackRepository,
  schedule: Schedule,
  headers: Headers,
  fail: (status: number, error: string) => Response
): Promise<Response> {
  const roundText = url.searchParams.get('round')
  const round = roundText === null ? null : Number(roundText)
  if (
    round !== null &&
    !(Number.isInteger(round) && round >= TEST_ROUND && round <= schedule.count)
  ) {
    return fail(400, 'INVALID_ROUND')
  }
  const format = url.searchParams.get('format') ?? 'csv'
  if (format !== 'csv' && format !== 'json') return fail(400, 'INVALID_FORMAT')
  const letters = await repository.letters(round)
  if (format === 'json') {
    return Response.json(
      {
        letters: letters.map(letter => ({
          ...letter,
          sentAt: new Date(letter.createdAt).toISOString()
        }))
      },
      { headers }
    )
  }
  headers.set('content-type', 'text/csv; charset=utf-8')
  headers.set(
    'content-disposition',
    `attachment; filename="noir-letters${round === null ? '' : `-round-${round}`}.csv"`
  )
  // The byte order mark makes Excel read the file as UTF-8
  return new Response(`\ufeff${lettersCsv(letters)}`, { headers })
}

const CSV_COLUMNS = [
  'round',
  'number',
  'sent_at',
  'persona',
  'prompts',
  'letter',
  'link',
  'address',
  'contact',
  'sender'
]

/** A CSV cell. Text that starts like a formula gets an apostrophe, so spreadsheets show it as text. */
function csvCell(value: string | number | null): string {
  const text = value === null ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}

export function lettersCsv(letters: readonly StoredLetter[]): string {
  const rows = letters.map(letter => [
    letter.round,
    letter.number,
    new Date(letter.createdAt).toISOString(),
    letter.persona,
    letter.prompts.join(' '),
    letter.letter,
    letter.link,
    letter.address,
    letter.contact,
    letter.sender
  ])
  return [CSV_COLUMNS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
