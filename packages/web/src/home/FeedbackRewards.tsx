/**
 * /feedback-rewards: the Community Feedback Rewards page. The letter comes first ("Dear Noir,"),
 * then how letters are chosen, what counts, and the small print. Letters go to the feedback
 * Worker through lib/feedback-letter.ts; the program's dates and copy are in feedbackProgram.ts.
 * Each round's public review is on /feedback-rewards/review (FeedbackReview.tsx).
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject
} from 'react'
import {
  LetterError,
  letterPayload,
  letterProblems,
  sendLetter,
  turnstileSiteKey,
  type LetterField,
  type Persona,
  type PromptId
} from '../lib/feedback-letter'
import { useTurnstile } from '../lib/turnstile'
import { FEEDBACK_REWARDS } from '../seo'
import {
  ANYTHING_ELSE,
  CRITERIA,
  OBJECTION_HOURS,
  PERSONAS,
  PROMPTS,
  WHAT_COUNTS,
  longMoment,
  postmark,
  prizeLine,
  programState,
  roundLine,
  scheduleLine,
  type ProgramState,
  type Round
} from './feedbackProgram'
import {
  COIN,
  FeedbackFooter,
  FeedbackHeader,
  REVIEW_PATH,
  ROUNDS,
  Stamps,
  TELEGRAM_URL,
  useNow,
  usePageTitle
} from './FeedbackParts'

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

/** The opening lines found in a letter, in the order they appear */
function promptsIn(letter: string): PromptId[] {
  return PROMPTS.map(prompt => ({ id: prompt.id, at: letter.indexOf(prompt.line) }))
    .filter(found => found.at !== -1)
    .sort((a, b) => a.at - b.at)
    .map(found => found.id)
}

export default function FeedbackRewards() {
  usePageTitle(FEEDBACK_REWARDS.title)
  // Checked every minute, so the letter opens and closes with the rounds
  const now = useNow(60_000)
  const state = programState(ROUNDS, now)
  return (
    <>
      <FeedbackHeader page="letter" />
      <main className="fb">
        <section className="fb-hero" aria-labelledby="fb-title">
          <div className="fb-wrap">
            <h1 id="fb-title">Tell us what we can improve</h1>
            <p className="fb-prize">
              <img src={COIN} alt="" />
              {prizeLine()}
            </p>
            <p className="fb-lede">
              Our goal is to be the best privacy wallet on the market, and that starts with your
              experience. Write to us about anything that feels confusing, slow or missing.{' '}
              {roundLine(state)}
            </p>
          </div>
        </section>
        <section className="fb-wrap" id="letter" aria-label="Your letter">
          <Letter state={state} />
        </section>
        <Rules
          id="fb-choose"
          title="How we choose"
          lede="We read every letter and post a public review when each round ends. Your address and contact are never shown. The final choice is ours."
        >
          <dl className="fb-list">
            {CRITERIA.map(criterion => (
              <div key={criterion.name}>
                <dt>{criterion.name}</dt>
                <dd>{criterion.about}</dd>
              </div>
            ))}
          </dl>
        </Rules>
        <Rules
          id="fb-counts"
          title="What counts"
          lede="Anything that makes Noir better. These are only examples."
        >
          <dl className="fb-list">
            {WHAT_COUNTS.map(id => {
              const prompt = PROMPTS.find(candidate => candidate.id === id)!
              return (
                <div key={id}>
                  <dt>{prompt.line}…</dt>
                  <dd>{prompt.covers}</dd>
                </div>
              )
            })}
            <div>
              <dt>Anything else</dt>
              <dd>{ANYTHING_ELSE}</dd>
            </div>
          </dl>
        </Rules>
        <Rules id="fb-small-print" title="Small print" lede="The rest of the rules, kept short.">
          <div className="fb-faq">
            <details>
              <summary>When does it run?</summary>
              <p>{scheduleLine(ROUNDS)} Each round is judged on its own, so you can win twice.</p>
            </details>
            <details>
              <summary>Who can win?</summary>
              <p>
                Anyone except Noir staff and official testers. Send as many letters as you like. If
                two people write about the same thing, the first one counts. Spam and extra accounts
                don’t.
              </p>
            </details>
            <details>
              <summary>How do I get paid?</summary>
              <p>
                We post the top three when a round ends. After {OBJECTION_HOURS} hours for
                objections, we send ZEC to the address in your letter.
              </p>
            </details>
          </div>
        </Rules>
      </main>
      <FeedbackFooter />
    </>
  )
}

function Rules({
  id,
  title,
  lede,
  children
}: {
  id: string
  title: string
  lede: string
  children: ReactNode
}) {
  return (
    <section className="fb-rules" aria-labelledby={id}>
      <div className="fb-wrap fb-rules-grid">
        <div>
          <h2 id={id}>{title}</h2>
          <p>{lede}</p>
        </div>
        {children}
      </div>
    </section>
  )
}

/** The letter while a round is open, the postmarked one once it's sent, or a note between rounds */
function Letter({ state }: { state: ProgramState }) {
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [sent, setSent] = useState<Round | null>(null)
  const sentTitle = useRef<HTMLHeadingElement>(null)
  const text = useRef<HTMLTextAreaElement>(null)
  const writingAgain = useRef(false)

  useEffect(() => {
    if (sent) {
      sentTitle.current?.focus()
    } else if (writingAgain.current) {
      writingAgain.current = false
      text.current?.focus()
    }
  }, [sent])

  if (state.phase === 'over') {
    return (
      <div className="fb-letter">
        <div className="fb-letter-top">
          <h2 className="fb-dear">Thank you</h2>
          <Stamps />
        </div>
        <div className="fb-letter-foot">
          <p>The trial has ended, so letters are closed. See what we heard in the public review.</p>
          <a className="fb-button" href={REVIEW_PATH}>
            Public review
          </a>
        </div>
      </div>
    )
  }

  if (sent) {
    return (
      <div className="fb-letter">
        <div className="fb-letter-top is-sent">
          <h2 className="fb-dear" ref={sentTitle} tabIndex={-1}>
            Letter sent
          </h2>
          <div className="fb-stamped">
            <Postmark lines={postmark(sent)} />
            <Stamps />
          </div>
        </div>
        <div className="fb-letter-foot">
          <p>
            We read every letter and post a public review when the round ends. Your address and
            contact stay private.
          </p>
          <div className="fb-letter-actions">
            <button
              type="button"
              className="fb-button"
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
              Write another
            </button>
            <a className="fb-text-link" href={REVIEW_PATH}>
              About the public review
            </a>
          </div>
        </div>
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
  onSent: (round: Round) => void
}) {
  const id = useId()
  const open = state.phase === 'live'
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
      // With Turnstile on, the letter waits a few seconds for its token if it isn't there yet
      const token = siteKey ? await turnstile.nextToken(10_000) : null
      if (siteKey && token === null) {
        setError('We couldn’t check that a person is writing. Reload the page and try again.')
        setSending(false)
        return
      }
      const { round } = await sendLetter(letterPayload(letter, token))
      onSent(ROUNDS.find(candidate => candidate.number === round) ?? state.round)
    } catch (caught) {
      const failure = caught instanceof LetterError ? caught : new LetterError(TRY_AGAIN)
      if (failure.field) {
        setProblems({ [failure.field]: failure.message })
        fields[failure.field].current?.focus()
      } else {
        setError(failure.message)
      }
      setSending(false)
    } finally {
      // Each token works once
      if (siteKey) turnstile.reset()
    }
  }

  const problem = (field: LetterField) =>
    problems[field] ? (
      <p className="fb-problem" id={`${id}-${field}-problem`}>
        {problems[field]}
      </p>
    ) : null
  const describedBy = (field: LetterField) =>
    problems[field] ? `${id}-${field}-problem` : undefined

  return (
    <form className="fb-letter" onSubmit={submit} noValidate>
      <div className="fb-letter-top">
        <div>
          <h2 className="fb-dear">Dear Noir,</h2>
          <div className="fb-persona" role="radiogroup" aria-labelledby={`${id}-persona`}>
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
        </div>
        <Stamps />
      </div>

      <div className="fb-prompts" role="group" aria-label="First lines">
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
      </div>

      <label className="sr" htmlFor={`${id}-letter`}>
        Your letter
      </label>
      <textarea
        id={`${id}-letter`}
        ref={text}
        className="fb-text"
        rows={5}
        value={draft.letter}
        placeholder="Pick a first line above, or just start writing."
        aria-invalid={problems.letter ? true : undefined}
        aria-describedby={describedBy('letter')}
        onChange={event => edit('letter', event.target.value)}
      />
      {problem('letter')}

      <div className="fb-field">
        <label htmlFor={`${id}-link`}>
          <b>Enclose a link</b> (optional)
        </label>
        <input
          id={`${id}-link`}
          ref={link}
          type="text"
          inputMode="url"
          autoComplete="url"
          placeholder="Google Doc or GitHub PR link"
          value={draft.link}
          aria-invalid={problems.link ? true : undefined}
          aria-describedby={describedBy('link')}
          onChange={event => edit('link', event.target.value)}
        />
        {problem('link')}
      </div>

      <div className="fb-pair">
        <div className="fb-field">
          <label htmlFor={`${id}-address`}>
            <b>If I win, send my ZEC to</b>
          </label>
          <input
            id={`${id}-address`}
            ref={address}
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Your ZEC shielded address"
            value={draft.address}
            aria-invalid={problems.address ? true : undefined}
            aria-describedby={describedBy('address')}
            onChange={event => edit('address', event.target.value)}
          />
          {problem('address')}
        </div>
        <div className="fb-field">
          <label htmlFor={`${id}-contact`}>
            <b>P.S. You can reach me at</b> (optional)
          </label>
          <input
            id={`${id}-contact`}
            ref={contact}
            type="text"
            autoComplete="off"
            placeholder="X, Telegram or email"
            value={draft.contact}
            aria-invalid={problems.contact ? true : undefined}
            aria-describedby={describedBy('contact')}
            onChange={event => edit('contact', event.target.value)}
          />
          {problem('contact')}
        </div>
      </div>

      {/* Hidden from people; scripts that fill in every field give themselves away */}
      <div className="fb-trap" aria-hidden="true">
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
      {siteKey && <div className="fb-turnstile" ref={turnstile.container} />}

      <div className="fb-send">
        <button type="submit" className="fb-button" disabled={!open || sending}>
          {sending ? 'Sending…' : 'Send letter'}
        </button>
        <p className="fb-note">
          {!open && (
            <strong>
              {state.phase === 'upcoming'
                ? `Letters open ${longMoment(state.round.start)}. `
                : 'Letters open once the round dates are set. '}
            </strong>
          )}
          Never include your recovery phrase or private keys. To report a bug that needs immediate
          attention,{' '}
          <a href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer">
            join our Telegram
          </a>{' '}
          and contact our team.
        </p>
      </div>
      <p className="fb-error" role="alert">
        {error}
      </p>
    </form>
  )
}

/** The round's postmark, its wavy lines running across the first stamp */
function Postmark({ lines }: { lines: readonly [string, string, string] }) {
  // One half-wave every 12 px
  const wave = `q6 -4.5 12 0${' t12 0'.repeat(11)}`
  return (
    <svg className="fb-postmark" viewBox="0 0 280 124" aria-hidden="true">
      <circle className="fb-postmark-ring" cx="62" cy="62" r="58" />
      <circle cx="62" cy="62" r="52" />
      {lines.map((line, index) => (
        <text key={index} x="62" y={46 + index * 23}>
          {line}
        </text>
      ))}
      {[40, 54, 68, 82].map(y => (
        <path key={y} d={`M116 ${y} ${wave}`} />
      ))}
    </svg>
  )
}
