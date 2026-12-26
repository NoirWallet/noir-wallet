/**
 * The letter on /feedback: checked here first, so most mistakes show up next to their
 * field, then sent to the feedback Worker (packages/web-vote, feedback-api.ts). The Worker answers
 * with the round the letter counts toward, never with how many letters there are.
 */
import { checkShieldedAddress, type AddressProblem } from './zcash-address'

/** Hosts that answer /api themselves: the live site, and the dev server (Vite's proxy) */
const OWN_API_HOSTS = new Set(['www.zknoir.com', 'zknoir.com', 'localhost', '127.0.0.1', ''])
const LIVE_SITE = 'https://www.zknoir.com'

/** The site's branch previews on Cloudflare Pages (FEEDBACK_PREVIEW_SUFFIX in the Worker) */
export const PREVIEW_SUFFIX = '.noir-wallet.pages.dev'

/** The round the Worker keeps test letters in (TEST_ROUND in feedback-api.ts) */
export const TEST_ROUND = 0

/**
 * Whether the page is a branch preview. Its letters are tests: the Worker takes them at any time,
 * keeps them in TEST_ROUND and marks them as tests in Slack, so they never count toward a round.
 */
export function isPreviewHost(
  hostname: string = typeof window === 'undefined' ? '' : window.location.hostname
): boolean {
  return hostname.length > PREVIEW_SUFFIX.length && hostname.endsWith(PREVIEW_SUFFIX)
}

/**
 * The address of a feedback endpoint. Branch previews (*.noir-wallet.pages.dev) have no /api of
 * their own, so they use the live one, which accepts them (FEEDBACK_PREVIEW_SUFFIX in the Worker).
 */
export function feedbackApi(
  path: string,
  hostname: string = typeof window === 'undefined' ? '' : window.location.hostname
): string {
  return OWN_API_HOSTS.has(hostname) ? path : `${LIVE_SITE}${path}`
}

/** The Worker's limits, in characters (LETTER_LIMITS in feedback-api.ts; the tests compare them) */
export const LETTER_LIMITS = { letterMin: 30, letterMax: 5000, link: 500, contact: 200 } as const

export type Persona = 'evm' | 'zcash' | 'both'
export type PromptId = 'lost' | 'wish' | 'confused' | 'slow' | 'broke'

export interface LetterDraft {
  persona: Persona | null
  /** The opening lines the writer picked, in order */
  prompts: PromptId[]
  letter: string
  link: string
  address: string
  contact: string
  /** The hidden field (a honeypot): only scripts fill it in */
  subject: string
}

export type LetterField = 'letter' | 'link' | 'address' | 'contact'

const ADDRESS_PROBLEMS: Record<AddressProblem, string> = {
  empty: 'Add the shielded ZEC address a prize should go to.',
  transparent: 'That’s a transparent address. Use a shielded one: it starts with u1.',
  quantumSafe: 'That’s a public Quantum-Safe address. Use a shielded one: it starts with u1.',
  sapling:
    'Since Zcash’s NU8 upgrade, a prize may not reach a zs1 address. Use one that starts with u1.',
  newUnified: 'We can’t pay zu1 addresses yet. Use one that starts with u1.',
  evm: 'That’s an EVM address, and prizes are paid in ZEC. Use a shielded address: it starts with u1.',
  testnet: 'That’s a testnet address. Use a mainnet shielded address: it starts with u1.',
  invalid: 'That doesn’t look like a shielded ZEC address. Check it for typos: it starts with u1.'
}

const LINK_PROBLEM = 'Use a full web link, such as a Google Doc or a GitHub pull request.'
const CONTACT_PROBLEM =
  'Write it as X-name or TG-name, or use an email address, so we know where to find you.'
const CONTACT_LENGTH_PROBLEM = `Keep it under ${LETTER_LIMITS.contact} characters.`
// Control characters other than tabs and line breaks, which the Worker refuses
const LETTER_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
const LINE_CONTROL = /[\u0000-\u001f\u007f]+/g

function characters(text: string): number {
  return [...text].length
}

/** A link typed without its scheme ("docs.google.com/…") gets https:// */
export function withScheme(link: string): string {
  const text = link.trim()
  if (text === '' || /^[a-z][a-z0-9+.-]*:/i.test(text)) return text
  return `https://${text}`
}

function isWebLink(text: string): boolean {
  if (characters(text) > LETTER_LIMITS.link) return false
  try {
    const url = new URL(text)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.')
  } catch {
    return false
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// Where the name is ("X", "tg", "t.me"), something between the two, then the name
const PROFILE =
  /^(?:https?:\/\/)?(?:www\.)?(x|x\.com|twitter|twitter\.com|tg|telegram|t\.me)(?:\s*[-:：/]\s*@?|\s+@?|@)(\w+)\/?$/i
// Mobile apps append share query strings ("?s=21") or fragments to profile links
const PROFILE_URL = /^(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com|t\.me)\//i

/**
 * A contact the way the team reads it: "X-name", "TG-name" or an email address, or several of them
 * with commas between. Profile links and small slips ("x: @name") are put into that form. Null when
 * it doesn't say where the name belongs, such as "@name" alone.
 */
export function contactOf(typed: string): string | null {
  const contacts = typed
    .split(/[,，;]/)
    .map(part => part.trim())
    .filter(part => part !== '')
    .map(part => {
      if (EMAIL.test(part)) return part
      const normalized = PROFILE_URL.test(part) ? part.replace(/[?#].*$/, '') : part
      const profile = PROFILE.exec(normalized)
      if (!profile) return null
      return `${/^(x|twitter)/i.test(profile[1]) ? 'X' : 'TG'}-${profile[2]}`
    })
  return contacts.includes(null) ? null : contacts.join(', ')
}

/** What to fix before the letter can go, by field; empty when it's ready */
export function letterProblems(draft: LetterDraft): Partial<Record<LetterField, string>> {
  const problems: Partial<Record<LetterField, string>> = {}
  const length = characters(draft.letter.trim())
  if (length === 0) {
    problems.letter = 'Write your letter first.'
  } else if (length < LETTER_LIMITS.letterMin) {
    problems.letter = `Tell us a little more: at least ${LETTER_LIMITS.letterMin} characters.`
  } else if (length > LETTER_LIMITS.letterMax) {
    problems.letter = `Keep it under ${LETTER_LIMITS.letterMax.toLocaleString('en-US')} characters, or enclose a link instead.`
  }
  const link = withScheme(draft.link.replace(LINE_CONTROL, ''))
  if (link !== '' && !isWebLink(link)) problems.link = LINK_PROBLEM
  const address = checkShieldedAddress(draft.address)
  if (!address.ok) problems.address = ADDRESS_PROBLEMS[address.problem]
  const contact = contactOf(draft.contact.replace(LINE_CONTROL, ' '))
  if (contact === null) {
    problems.contact = CONTACT_PROBLEM
  } else if (characters(contact) > LETTER_LIMITS.contact) {
    problems.contact = CONTACT_LENGTH_PROBLEM
  }
  return problems
}

/** The letter as the Worker takes it */
export function letterPayload(draft: LetterDraft, turnstileToken: string | null) {
  const contact = draft.contact.replace(LINE_CONTROL, ' ').trim()
  return {
    persona: draft.persona,
    prompts: draft.prompts,
    letter: draft.letter.replace(/\r\n?/g, '\n').replace(LETTER_CONTROL, '').trim(),
    link: withScheme(draft.link.replace(LINE_CONTROL, '')),
    address: draft.address,
    contact: contactOf(contact) ?? contact,
    subject: draft.subject,
    ...(turnstileToken ? { turnstileToken } : {})
  }
}

/** Why a letter didn't go, and the field to fix when it's one of them */
export class LetterError extends Error {
  constructor(
    message: string,
    readonly field: LetterField | null = null
  ) {
    super(message)
  }
}

const TRY_AGAIN = 'Your letter couldn’t be sent. Please try again in a moment.'

/** The Worker wants a Turnstile token, and the letter's was missing or no longer good */
export const NOT_CHECKED = new LetterError(
  'We couldn’t check that a person sent this. Please try again.'
)

/** What the Worker's error codes mean to the writer */
const ERRORS: Record<string, LetterError> = {
  INVALID_LETTER: new LetterError(
    `Your letter needs ${LETTER_LIMITS.letterMin} to ${LETTER_LIMITS.letterMax.toLocaleString('en-US')} characters.`,
    'letter'
  ),
  INVALID_ADDRESS: new LetterError(ADDRESS_PROBLEMS.invalid, 'address'),
  INVALID_LINK: new LetterError(LINK_PROBLEM, 'link'),
  INVALID_CONTACT: new LetterError(CONTACT_LENGTH_PROBLEM, 'contact'),
  NOT_OPEN: new LetterError('Letters aren’t open yet. Please come back when the round starts.'),
  CLOSED: new LetterError('Letters are closed: the last round is over.'),
  RATE_LIMITED: new LetterError(
    'You’ve sent several letters in a short time. Please send this one in an hour.'
  ),
  TURNSTILE_FAILED: NOT_CHECKED,
  ROUND_FULL: new LetterError('We can’t take more letters right now. Please try again later.')
}

export async function sendLetter(
  payload: ReturnType<typeof letterPayload>,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<{ round: number }> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const timeout = setTimeout(abort, 15_000)
  try {
    let response: Response
    try {
      response = await fetcher(feedbackApi('/api/feedback'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        cache: 'no-store',
        signal: controller.signal
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new LetterError(TRY_AGAIN)
    }
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const code =
        typeof body === 'object' && body !== null && 'error' in body ? String(body.error) : ''
      throw ERRORS[code] ?? new LetterError(TRY_AGAIN)
    }
    if (
      typeof body !== 'object' ||
      body === null ||
      !('ok' in body) ||
      body.ok !== true ||
      !('round' in body) ||
      typeof body.round !== 'number'
    ) {
      throw new LetterError(TRY_AGAIN)
    }
    return { round: body.round }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}

/** The Turnstile site key when the Worker has Turnstile on; null when it's off or can't be asked */
export async function turnstileSiteKey(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<string | null> {
  try {
    const response = await fetcher(feedbackApi('/api/feedback/config'), {
      cache: 'no-store',
      signal
    })
    const body: unknown = response.ok ? await response.json() : null
    return typeof body === 'object' &&
      body !== null &&
      'turnstile' in body &&
      typeof body.turnstile === 'string' &&
      body.turnstile !== ''
      ? body.turnstile
      : null
  } catch {
    return null
  }
}
