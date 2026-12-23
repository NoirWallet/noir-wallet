import type {
  FeedbackRepository,
  LetterEntry,
  Persona,
  Prompt,
  StoredLetter,
  SubmitOutcome
} from './feedback-api'

/** Letters one sender (senderOf) can send per hour and per day */
export const SENDER_LIMITS = { hour: 5, day: 20 } as const
/** Letters one round can take: a backstop against a flood */
export const ROUND_CAPACITY = 10_000
/** Letters posted to Slack one by one per hour; past that, one note says the rest are in the export */
export const NOTICES_PER_HOUR = 20

/** What to tell the team's Slack channel about a new letter (slack.ts): never its address or contact */
export type Notice =
  | {
      kind: 'letter'
      round: number
      number: number
      persona: Persona | null
      letter: string
      link: string | null
      contact: boolean
    }
  | { kind: 'overflow' }

/** A kept letter, with the note for Slack if it gets one */
export type SubmitResult =
  | { ok: true; notice: Notice | null }
  | Exclude<SubmitOutcome, { ok: true }>

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

type LetterRow = {
  round: number
  number: number
  created_at: number
  persona: string | null
  prompts: string
  letter: string
  link: string | null
  address: string
  contact: string | null
  sender: string
}

/**
 * What counts as one sender: an IPv4 address, or the /64 network of an IPv6 one. A connection gets
 * a whole /64, and its devices change their address within it.
 */
export function senderOf(ip: string): string {
  const mapped = /^::ffff:([\d.]+)$/i.exec(ip)
  if (mapped) return mapped[1]
  if (!ip.includes(':')) return ip
  const [head, tail = ''] = ip.split('::')
  const before = head.split(':').filter(group => group !== '')
  const after = tail.split(':').filter(group => group !== '')
  const zeros = Array<string>(Math.max(0, 8 - before.length - after.length)).fill('0')
  const network = [...before, ...zeros, ...after].slice(0, 4)
  return `${network.map(group => parseInt(group, 16).toString(16)).join(':')}::/64`
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** The letters, in the FeedbackLetters Durable Object's SQLite storage */
export class FeedbackStore implements FeedbackRepository {
  constructor(
    private readonly sql: Pick<SqlStorage, 'exec'>,
    private readonly transaction: <T>(callback: () => T) => T = callback => callback()
  ) {
    sql.exec(
      'CREATE TABLE IF NOT EXISTS feedback_letters (id INTEGER PRIMARY KEY AUTOINCREMENT, round INTEGER NOT NULL, number INTEGER NOT NULL, created_at INTEGER NOT NULL, persona TEXT, prompts TEXT NOT NULL, letter TEXT NOT NULL, link TEXT, address TEXT NOT NULL, contact TEXT, sender TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE, UNIQUE (round, number))'
    )
    sql.exec(
      'CREATE INDEX IF NOT EXISTS feedback_letters_sender ON feedback_letters (sender, created_at)'
    )
    sql.exec(
      'CREATE TABLE IF NOT EXISTS feedback_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'
    )
    sql.exec(
      'CREATE TABLE IF NOT EXISTS feedback_notices (hour INTEGER PRIMARY KEY, sent INTEGER NOT NULL)'
    )
  }

  async submit(entry: LetterEntry, round: number, ip: string, now: number): Promise<SubmitResult> {
    // The IP address is kept only as a salted hash: enough to limit and group senders
    const sender = await sha256Hex(`${this.salt()}:${senderOf(ip)}`)
    const fingerprint = await sha256Hex(JSON.stringify([round, entry.address, entry.letter]))
    return this.transaction((): SubmitResult => {
      // The same letter sent again is already in: a double click, a retry, or a writer adding the
      // link or contact they left out. What it brings is kept, and what it leaves out stays.
      const sent = this.sql
        .exec<{ id: number }>('SELECT id FROM feedback_letters WHERE fingerprint = ?', fingerprint)
        .toArray()
      if (sent.length) {
        this.sql.exec(
          'UPDATE feedback_letters SET persona = COALESCE(?, persona), link = COALESCE(?, link), contact = COALESCE(?, contact) WHERE id = ?',
          entry.persona,
          entry.link,
          entry.contact,
          sent[0].id
        )
        return { ok: true, notice: null }
      }
      const recent = this.sql
        .exec<{
          hour: number
          day: number
        }>(
          'SELECT COUNT(CASE WHEN created_at > ? THEN 1 END) AS hour, COUNT(*) AS day FROM feedback_letters WHERE sender = ? AND created_at > ?',
          now - HOUR_MS,
          sender,
          now - DAY_MS
        )
        .one()
      if (recent.hour >= SENDER_LIMITS.hour || recent.day >= SENDER_LIMITS.day) {
        return { ok: false, reason: 'rate-limited' }
      }
      const { last } = this.sql
        .exec<{
          last: number
        }>('SELECT COALESCE(MAX(number), 0) AS last FROM feedback_letters WHERE round = ?', round)
        .one()
      if (last >= ROUND_CAPACITY) return { ok: false, reason: 'round-full' }
      this.sql.exec(
        'INSERT INTO feedback_letters (round, number, created_at, persona, prompts, letter, link, address, contact, sender, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        round,
        last + 1,
        now,
        entry.persona,
        entry.prompts.join(','),
        entry.letter,
        entry.link,
        entry.address,
        entry.contact,
        sender,
        fingerprint
      )
      return { ok: true, notice: this.notice(entry, round, last + 1, now) }
    })
  }

  /** Counts the hour's Slack notes: a note per letter up to the limit, then one saying so */
  private notice(entry: LetterEntry, round: number, number: number, now: number): Notice | null {
    const hour = Math.floor(now / HOUR_MS)
    this.sql.exec('DELETE FROM feedback_notices WHERE hour < ?', hour - 48)
    const { sent } = this.sql
      .exec<{
        sent: number
      }>(
        'INSERT INTO feedback_notices (hour, sent) VALUES (?, 1) ON CONFLICT (hour) DO UPDATE SET sent = sent + 1 RETURNING sent',
        hour
      )
      .one()
    if (sent > NOTICES_PER_HOUR + 1) return null
    if (sent > NOTICES_PER_HOUR) return { kind: 'overflow' }
    return {
      kind: 'letter',
      round,
      number,
      persona: entry.persona,
      letter: entry.letter,
      link: entry.link,
      contact: entry.contact !== null
    }
  }

  letters(round: number | null): StoredLetter[] {
    return this.sql
      .exec<LetterRow>(
        'SELECT round, number, created_at, persona, prompts, letter, link, address, contact, sender FROM feedback_letters WHERE ? IS NULL OR round = ? ORDER BY round, number',
        round,
        round
      )
      .toArray()
      .map(row => ({
        round: row.round,
        number: row.number,
        createdAt: row.created_at,
        persona: row.persona as Persona | null,
        prompts: row.prompts === '' ? [] : (row.prompts.split(',') as Prompt[]),
        letter: row.letter,
        link: row.link,
        address: row.address,
        contact: row.contact,
        sender: row.sender.slice(0, 10)
      }))
  }

  /** A random salt for the senders' hashes, made once and kept */
  private salt(): string {
    const read = () =>
      this.sql
        .exec<{ value: string }>("SELECT value FROM feedback_settings WHERE key = 'sender_salt'")
        .toArray()[0]?.value
    const existing = read()
    if (existing) return existing
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    this.sql.exec(
      "INSERT INTO feedback_settings (key, value) VALUES ('sender_salt', ?) ON CONFLICT (key) DO NOTHING",
      [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
    )
    return read() ?? ''
  }
}
