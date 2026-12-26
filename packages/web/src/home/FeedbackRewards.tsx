/**
 * /feedback: the Community Feedback Rewards page, in the home page's look (site.css for
 * the header, footer, type and buttons; feedback-rewards.css for the rest). It is kept short: a
 * title, then the letter ("Dear Noir,") on a sheet of cream writing paper, with the rules in a
 * narrow column beside it, so writing and reading take little time. Each round's public review opens in a dialog (FeedbackReview.tsx).
 * Letters go to the feedback Worker through lib/feedback-letter.ts; dates and copy are in
 * feedbackProgram.ts.
 */
import './feedback-rewards.css'
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import {
  LetterError,
  NOT_CHECKED,
  TEST_ROUND,
  isPreviewHost,
  letterPayload,
  letterProblems,
  sendLetter,
  turnstileSiteKey,
  type LetterDraft,
  type LetterField,
  type Persona,
  type PromptId
} from '../lib/feedback-letter'
import { useTurnstile } from '../lib/turnstile'
import { checkShieldedAddress } from '../lib/zcash-address'
import { FEEDBACK_REWARDS } from '../seo'
import { SOCIAL } from './content'
import {
  BUG_BOUNTY_URL,
  FIRST_ROUND_START,
  OBJECTION_HOURS,
  PERSONAS,
  PRIZES,
  PROMPTS,
  ROUND_POOL,
  SECURITY_EMAIL,
  changeoverLine,
  longMoment,
  programState,
  roundDates,
  roundLine,
  roundsFrom,
  type ProgramState
} from './feedbackProgram'
import { PublicReview } from './FeedbackReview'
import { Icon } from './Icon'
import { SiteFooter, SiteHeader } from './Site'

const ROUNDS = roundsFrom(FIRST_ROUND_START)
const TELEGRAM_URL = SOCIAL.find(link => link.name === 'telegram')!.href
/** A link to the page with this hash opens the Public Review */
const REVIEW_HASH = '#public-review'
/** On a branch preview the letter is open at any time, and what it sends is a test letter */
const PREVIEW = isPreviewHost()

type Draft = {
  persona: Persona | null
  letter: string
  link: string
  address: string
  contact: string
  /** The hidden field (a honeypot) */
  subject: string
}

const EMPTY: Draft = { persona: null, letter: '', link: '', address: '', contact: '', subject: '' }
const FIELDS: readonly LetterField[] = ['letter', 'link', 'address', 'contact']
const TRY_AGAIN = 'Your letter couldn’t be sent. Please try again in a moment.'

/** The time now, refreshed every `ms` milliseconds */
function useNow(ms: number): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), ms)
    return () => window.clearInterval(timer)
  }, [ms])
  return now
}

/** The opening lines found in a letter, in the order they appear */
function promptsIn(letter: string): PromptId[] {
  return PROMPTS.map(prompt => ({ id: prompt.id, at: letter.indexOf(prompt.line) }))
    .filter(found => found.at !== -1)
    .sort((a, b) => a.at - b.at)
    .map(found => found.id)
}

export default function FeedbackRewards() {
  useEffect(() => {
    const previous = document.title
    document.title = FEEDBACK_REWARDS.title
    return () => {
      document.title = previous
    }
  }, [])

  // Checked every minute, so the letter opens and closes with the rounds
  const now = useNow(60_000)
  const state = programState(ROUNDS, now)
  const review = useRef<HTMLDialogElement>(null)
  const text = useRef<HTMLTextAreaElement>(null)

  const openReview = () => {
    const dialog = review.current
    if (!dialog || dialog.open) return
    dialog.showModal()
    // Focus on the dialog itself, so its close button doesn't start out with a focus ring
    dialog.focus()
  }

  /** Takes the writer to the letter, ready to type when it's open */
  const toLetter = () => {
    review.current?.close()
    document.getElementById('letter')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    text.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (window.location.hash === REVIEW_HASH) openReview()
  }, [])

  return (
    <>
      <SiteHeader base="/" />
      <main className="fr wrap-n">
        <header className="fr-intro">
          <h1 id="fr-title">Tell Us What We Can Improve</h1>
          <p className="fr-lede">
            Write to us about anything that feels confusing, slow or missing. The best three letters
            share <b>{ROUND_POOL} ZEC</b>. {roundLine(state)}
          </p>
        </header>
        <div className="fr-grid">
          <section id="letter" aria-label="Your letter">
            <Letter state={state} text={text} onReview={openReview} />
          </section>
          <Rules onReview={openReview} />
        </div>
      </main>
      <SiteFooter statue={false} />
      <PublicReview
        dialog={review}
        rounds={ROUNDS}
        now={now}
        onWrite={toLetter}
        onClose={() => {
          // Closing it takes the review's address off the page's address
          if (window.location.hash === REVIEW_HASH) {
            const { pathname, search } = window.location
            window.history.replaceState(window.history.state, '', pathname + search)
          }
        }}
      />
    </>
  )
}

/** The rules in short, beside the letter */
function Rules({ onReview }: { onReview: () => void }) {
  return (
    <aside className="fr-rules" aria-label="How it works">
      <dl>
        <div>
          <dt>Prizes, every round</dt>
          <dd>
            {PRIZES.map((prize, index) => (
              <span key={prize.place}>
                {index > 0 && ' · '}
                <b>{prize.amount}</b>
              </span>
            ))}{' '}
            ZEC for the top three letters.
          </dd>
        </div>
        <div>
          <dt>How we choose</dt>
          <dd>
            Usefulness first: how well it fits Noir, and whether we can act on it. Then impact and
            creativity.
          </dd>
        </div>
        <div>
          <dt>What counts</dt>
          <dd>
            Anything that makes Noir better: something broken or slow, a confusing screen or text,
            an idea people would use.
          </dd>
        </div>
      </dl>
      <div className="fr-faq">
        <details>
          <summary>When does it run?</summary>
          <ul className="fr-dates">
            {ROUNDS.map(round => (
              <li key={round.number}>
                <span>Round {round.number}</span>
                {roundDates(round)}
              </li>
            ))}
          </ul>
          <p>
            {changeoverLine(ROUNDS)} Each one is judged on its own, so you can win more than once.
          </p>
        </details>
        <details>
          <summary>Who can win?</summary>
          <p>
            Anyone except Noir staff and official testers. Send as many letters as you like. If two
            people write about the same thing, the first one counts. Spam and extra accounts don’t.
          </p>
        </details>
        <details>
          <summary>How do I get paid?</summary>
          <p>
            We post the top three when a round ends. After {OBJECTION_HOURS} hours for objections,
            we send ZEC to the address in your letter.
          </p>
        </details>
      </div>
      <p className="fr-rules-links">
        <button type="button" className="fr-link" onClick={onReview}>
          Public review
          <Icon name="arrow" />
        </button>
        <span>
          Security issue? Report it privately:{' '}
          {BUG_BOUNTY_URL && (
            <>
              <a
                className="fr-link"
                href={BUG_BOUNTY_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                HackenProof
                <Icon name="external" />
              </a>{' '}
              or{' '}
            </>
          )}
          <a className="fr-link" href={`mailto:${SECURITY_EMAIL}`}>
            {SECURITY_EMAIL}
          </a>
        </span>
      </p>
    </aside>
  )
}

/** The letter while a round is open, a note once it's sent, or after the last round */
function Letter({
  state,
  text,
  onReview
}: {
  state: ProgramState
  text: RefObject<HTMLTextAreaElement | null>
  onReview: () => void
}) {
  const [draft, setDraft] = useState<Draft>(EMPTY)
  // The round the Worker says the letter counts toward (TEST_ROUND for a test letter)
  const [sent, setSent] = useState<number | null>(null)
  const sentTitle = useRef<HTMLHeadingElement>(null)
  const writingAgain = useRef(false)

  useEffect(() => {
    if (sent !== null) {
      sentTitle.current?.focus()
    } else if (writingAgain.current) {
      writingAgain.current = false
      text.current?.focus()
    }
  }, [sent, text])

  if (state.phase === 'over') {
    return (
      <div className="fr-done fr-paper">
        <h2 className="fr-dear">Thank you for writing to us.</h2>
        <p className="fr-done-text">All rounds are over, so letters are closed.</p>
        <p className="fr-done-actions">
          <button type="button" className="fr-link" onClick={onReview}>
            See the public review
            <Icon name="arrow" />
          </button>
        </p>
      </div>
    )
  }

  if (sent !== null) {
    const round = ROUNDS.find(candidate => candidate.number === sent)
    return (
      <div className="fr-done fr-paper">
        <h2 className="fr-dear" ref={sentTitle} tabIndex={-1}>
          <Icon name="check" />
          {sent === TEST_ROUND ? 'Test letter sent.' : 'Letter sent. Thank you!'}
        </h2>
        {sent === TEST_ROUND ? (
          <p className="fr-done-text">
            It came from a branch preview, so it’s kept apart as a test and never counts toward a
            round. Slack shows it as a test letter.
          </p>
        ) : (
          <p className="fr-done-text">
            It counts toward Round {sent}
            {round && ` (${roundDates(round)})`}. We read every letter and post a public review when
            the round ends. Your address and contact stay private.
          </p>
        )}
        <p className="fr-done-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              // A new letter, from the same writer
              writingAgain.current = true
              setDraft(current => ({
                ...EMPTY,
                persona: current.persona,
                address: current.address,
                contact: current.contact
              }))
              setSent(null)
            }}
          >
            Write Another
          </button>
          <button type="button" className="fr-link" onClick={onReview}>
            About the public review
            <Icon name="arrow" />
          </button>
        </p>
      </div>
    )
  }

  return (
    <LetterForm
      state={state}
      draft={draft}
      setDraft={setDraft}
      text={text}
      onSent={round => setSent(round)}
    />
  )
}

function LetterForm({
  state,
  draft,
  setDraft,
  text,
  onSent
}: {
  state: ProgramState
  draft: Draft
  setDraft: (update: (current: Draft) => Draft) => void
  text: RefObject<HTMLTextAreaElement | null>
  onSent: (round: number) => void
}) {
  const id = useId()
  const open = state.phase === 'live' || PREVIEW
  const [problems, setProblems] = useState<Partial<Record<LetterField, string>>>({})
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [siteKey, setSiteKey] = useState<string | null>(null)
  const turnstile = useTurnstile(siteKey)
  const link = useRef<HTMLInputElement>(null)
  const address = useRef<HTMLInputElement>(null)
  const contact = useRef<HTMLInputElement>(null)
  const fields = { letter: text, link, address, contact }

  // Whether the Worker wants a Turnstile token with each letter
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void turnstileSiteKey(controller.signal).then(key => {
      if (!controller.signal.aborted) setSiteKey(key)
    })
    return () => controller.abort()
  }, [open])

  const edit = (field: keyof Draft, value: string) => {
    setDraft(current => ({ ...current, [field]: value }))
    if (field in problems) {
      setProblems(current => ({ ...current, [field]: undefined }))
    }
    setError(null)
  }

  /** Starts the letter with an opening line, or adds one as a new paragraph */
  const pickPrompt = (line: string) => {
    const area = text.current
    const current = draft.letter.trim()
    const fresh = current === '' || PROMPTS.some(prompt => current === prompt.line)
    const letter = fresh ? `${line} ` : `${draft.letter.trimEnd()}\n\n${line} `
    edit('letter', letter)
    // Write on from the end of the new line
    requestAnimationFrame(() => {
      if (!area) return
      area.focus()
      area.setSelectionRange(letter.length, letter.length)
    })
  }

  /** Sends the letter, with a Turnstile token when the Worker wants one (key) */
  const send = async (letter: LetterDraft, key: string | null) => {
    // The token takes a few seconds if it isn't there yet
    const token = key === null ? null : await turnstile.nextToken(10_000)
    if (key !== null && token === null) {
      throw new LetterError(
        'We couldn’t check that a person is writing. If there’s a box to tick above, tick it and send again. If not, copy your letter and reload the page.'
      )
    }
    try {
      return await sendLetter(letterPayload(letter, token))
    } finally {
      // Each token works once
      if (key !== null) turnstile.reset()
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!open || sending) return
    const letter = { ...draft, prompts: promptsIn(draft.letter) }
    const found = letterProblems(letter)
    setProblems(found)
    const first = FIELDS.find(field => found[field])
    if (first) {
      fields[first].current?.focus()
      return
    }
    setSending(true)
    setError(null)
    try {
      const { round } = await send(letter, siteKey).catch(async (refusal: unknown) => {
        // Turnstile went on after this page was opened: load it, and send the letter again
        const key = refusal === NOT_CHECKED && siteKey === null ? await turnstileSiteKey() : null
        if (key === null) throw refusal
        setSiteKey(key)
        return send(letter, key)
      })
      onSent(round)
    } catch (caught) {
      const failure = caught instanceof LetterError ? caught : new LetterError(TRY_AGAIN)
      if (failure.field) {
        setProblems({ [failure.field]: failure.message })
        fields[failure.field].current?.focus()
      } else {
        setError(failure.message)
      }
      setSending(false)
    }
  }

  /** Tells the writer about a wrong address as they leave the field: a prize would be lost on it */
  const checkAddress = () => {
    if (draft.address.trim() === '') return
    const { address: found } = letterProblems({ ...draft, prompts: [] })
    if (found) setProblems(current => ({ ...current, address: found }))
  }

  const problem = (field: LetterField) =>
    problems[field] ? (
      <p className="fr-problem" id={`${id}-${field}-problem`}>
        {problems[field]}
      </p>
    ) : null
  const describedBy = (field: LetterField) =>
    problems[field] ? `${id}-${field}-problem` : undefined

  return (
    <form className="fr-letter fr-paper" onSubmit={submit} noValidate>
      <h2 className="fr-dear">Dear Noir,</h2>
      <div className="fr-persona" role="radiogroup" aria-labelledby={`${id}-persona`}>
        <span id={`${id}-persona`}>I’m</span>
        {PERSONAS.map(persona => (
          <label key={persona.id}>
            <input
              type="radio"
              name="persona"
              value={persona.id}
              checked={draft.persona === persona.id}
              onChange={() => setDraft(current => ({ ...current, persona: persona.id }))}
            />
            {persona.label}
          </label>
        ))}
      </div>

      <p className="fr-starters" role="group" aria-label="First lines">
        {PROMPTS.map(prompt => (
          <button
            key={prompt.id}
            type="button"
            aria-pressed={draft.letter.includes(prompt.line)}
            onClick={() => pickPrompt(prompt.line)}
          >
            {prompt.line}…
          </button>
        ))}
      </p>

      <label className="sr" htmlFor={`${id}-letter`}>
        Your letter
      </label>
      <textarea
        id={`${id}-letter`}
        ref={text}
        className="fr-text"
        rows={5}
        value={draft.letter}
        placeholder="Pick a first line above, or just start writing."
        aria-invalid={problems.letter ? true : undefined}
        aria-describedby={describedBy('letter')}
        onChange={event => edit('letter', event.target.value)}
      />
      {problem('letter')}

      <div className="fr-line">
        <label htmlFor={`${id}-link`}>Enclosed:</label>
        <input
          id={`${id}-link`}
          ref={link}
          type="text"
          inputMode="url"
          autoComplete="url"
          placeholder="a Google Doc or PR link (optional)"
          value={draft.link}
          aria-invalid={problems.link ? true : undefined}
          aria-describedby={describedBy('link')}
          onChange={event => edit('link', event.target.value)}
        />
      </div>
      {problem('link')}
      <div className="fr-line">
        <label htmlFor={`${id}-address`}>If I win, send my ZEC to</label>
        <input
          id={`${id}-address`}
          ref={address}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="my shielded address, u1…"
          value={draft.address}
          aria-invalid={problems.address ? true : undefined}
          aria-describedby={describedBy('address') ?? `${id}-address-hint`}
          onChange={event => edit('address', event.target.value)}
          onBlur={checkAddress}
        />
      </div>
      {problem('address') ?? (
        <p className="fr-hint" id={`${id}-address-hint`}>
          {checkShieldedAddress(draft.address).ok ? (
            <>
              <Icon name="check" />
              That’s a shielded address.
            </>
          ) : (
            'Any wallet’s u1… address works. In Noir, find it under Receive, ZEC, Zcash Shield.'
          )}
        </p>
      )}
      <div className="fr-line">
        <label htmlFor={`${id}-contact`}>P.S. You can reach me at</label>
        <input
          id={`${id}-contact`}
          ref={contact}
          type="text"
          autoComplete="off"
          placeholder="X-name, TG-name or email (optional)"
          value={draft.contact}
          aria-invalid={problems.contact ? true : undefined}
          aria-describedby={describedBy('contact')}
          onChange={event => edit('contact', event.target.value)}
        />
      </div>
      {problem('contact')}

      {/* Hidden from people; scripts that fill in every field give themselves away */}
      <div className="fr-trap" aria-hidden="true">
        <label>
          Subject
          <input
            type="text"
            name="subject"
            tabIndex={-1}
            autoComplete="off"
            value={draft.subject}
            onChange={event => edit('subject', event.target.value)}
          />
        </label>
      </div>
      {siteKey && <div className="fr-turnstile" ref={turnstile.container} />}

      <div className="fr-send">
        <button type="submit" className="btn btn-sm" disabled={!open || sending}>
          {sending ? 'Sending…' : 'Send Letter'}
        </button>
        <p className="fr-note">
          {PREVIEW && (
            <strong>
              Branch preview: this sends a test letter, which never counts toward a round.{' '}
            </strong>
          )}
          {!open && (
            <strong>
              {state.phase === 'upcoming'
                ? `Letters open ${longMoment(state.round.start)}. `
                : 'Letters open once the round dates are set. '}
            </strong>
          )}
          We may quote your letter in the public review, but never show your address or contact.
          Never include your recovery phrase or private keys. Urgent bug?{' '}
          <a href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer">
            Tell us on Telegram
          </a>
          , but never a security issue.
        </p>
      </div>
      <p className="fr-error" role="alert">
        {error}
      </p>
    </form>
  )
}
