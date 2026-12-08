/**
 * /feedback-rewards: the Community Feedback Rewards page, in the home page's look. It shares the
 * header, footer, buttons and section titles with the home page (site.css); its own parts are
 * styled in feedback-rewards.css. The letter comes first ("Dear Noir,"), then how letters are
 * chosen, what counts, and the small print. Each round's public review opens in a dialog
 * (FeedbackReview.tsx). Letters go to the feedback Worker through lib/feedback-letter.ts; the
 * program's dates and copy are in feedbackProgram.ts.
 */
import './feedback-rewards.css'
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
import { SOCIAL } from './content'
import {
  ANYTHING_ELSE,
  BUG_BOUNTY_URL,
  CRITERIA,
  FIRST_ROUND_START,
  OBJECTION_HOURS,
  PERSONAS,
  PRIZES,
  PROMPTS,
  ROUND_POOL,
  WHAT_COUNTS,
  longMoment,
  programState,
  roundDates,
  roundLine,
  roundsFrom,
  scheduleLine,
  type ProgramState,
  type Round
} from './feedbackProgram'
import { PublicReview } from './FeedbackReview'
import { Icon } from './Icon'
import { useReveals, useSpotlight } from './motion'
import { SiteFooter, SiteHeader } from './Site'

// The 3D coin the campaign uses (108 × 108)
const COIN = '/shield-and-win/zec-coin.png'
const ROUNDS = roundsFrom(FIRST_ROUND_START)
const TELEGRAM_URL = SOCIAL.find(link => link.name === 'telegram')!.href
/** A link to the page with this hash opens the Public Review */
const REVIEW_HASH = '#public-review'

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
  useReveals()
  useSpotlight()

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
      <main className="fr">
        <section className="fr-hero" aria-labelledby="fr-title">
          <div className="wrap-n">
            <p className="eyebrow" data-reveal="up">
              Community Feedback Rewards
            </p>
            <h1 id="fr-title" data-reveal="up">
              Tell Us What We Can Improve
            </h1>
            <p className="fr-prize" data-reveal="up">
              <img src={COIN} alt="" width={40} height={40} />
              <span>
                Win up to <b>{PRIZES[0].amount} ZEC</b>. The best three letters share{' '}
                <b>{ROUND_POOL} ZEC</b>.
              </span>
            </p>
            <p className="fr-lede" data-reveal="up">
              Our goal is to be the best privacy wallet on the market, and that starts with your
              experience. Write to us about anything that feels confusing, slow or missing.{' '}
              {roundLine(state)}
            </p>
            <div className="cta-row" data-reveal="up">
              <button type="button" className="btn" onClick={toLetter}>
                <Icon name="arrow" />
                Write a Letter
              </button>
              <button type="button" className="btn btn-ghost" onClick={openReview}>
                Public Review
              </button>
            </div>
          </div>
        </section>

        <section className="fr-letter-sec" id="letter" aria-label="Your letter">
          <div className="wrap-n">
            <Letter state={state} text={text} onReview={openReview} />
          </div>
        </section>

        <section className="fr-sec" id="how-we-choose" aria-labelledby="choose-title">
          <div className="wrap-n">
            <SectionHead id="choose-title" eyebrow="Judging" title="How We Choose">
              We read every letter and post a public review when each round ends. Your address and
              contact are never shown. The final choice is ours.
            </SectionHead>
            <ol className="fr-choose">
              {CRITERIA.map((criterion, index) => (
                <li key={criterion.name} className="fr-panel spot" data-reveal="up">
                  <span className="fr-no doto">0{index + 1}</span>
                  <h3>{criterion.name}</h3>
                  <p>{criterion.about}</p>
                </li>
              ))}
            </ol>
            <button type="button" className="fr-link" onClick={openReview} data-reveal="up">
              See the Public Review
              <Icon name="arrow" />
            </button>
          </div>
        </section>

        <section className="fr-sec" id="what-counts" aria-labelledby="counts-title">
          <div className="wrap-n">
            <SectionHead id="counts-title" eyebrow="Ideas" title="What Counts">
              Anything that makes Noir better. These are only examples.
            </SectionHead>
            <ul className="fr-counts">
              {WHAT_COUNTS.map(id => {
                const prompt = PROMPTS.find(candidate => candidate.id === id)!
                return (
                  <li key={id} className="fr-panel spot" data-reveal="up">
                    <h3>“{prompt.line}…”</h3>
                    <p>{prompt.covers}</p>
                  </li>
                )
              })}
              <li className="fr-panel spot" data-reveal="up">
                <h3>Anything Else</h3>
                <p>{ANYTHING_ELSE}</p>
              </li>
            </ul>
          </div>
        </section>

        <section className="fr-sec fr-last" id="small-print" aria-labelledby="small-title">
          <div className="wrap-n fr-split">
            <div>
              <SectionHead id="small-title" eyebrow="Rules" title="Small Print">
                The rest of the rules, kept short.
              </SectionHead>
              {BUG_BOUNTY_URL && (
                <div className="fr-callout is-security" data-reveal="up">
                  <Icon name="shield" />
                  <h3>Found a Security Vulnerability?</h3>
                  <p>
                    Issues involving fund safety, unauthorized transactions or privacy leaks go
                    privately to our HackenProof bug bounty, not into a letter.
                  </p>
                  <a href={BUG_BOUNTY_URL} target="_blank" rel="noopener noreferrer">
                    Report on HackenProof
                    <Icon name="external" className="ext" />
                  </a>
                </div>
              )}
            </div>
            <div className="fr-faq">
              <details data-reveal="up">
                <summary>When does it run?</summary>
                <p className="fr-answer">
                  {scheduleLine(ROUNDS)} Each round is judged on its own, so you can win twice.
                </p>
              </details>
              <details data-reveal="up">
                <summary>Who can win?</summary>
                <p className="fr-answer">
                  Anyone except Noir staff and official testers. Send as many letters as you like.
                  If two people write about the same thing, the first one counts. Spam and extra
                  accounts don’t.
                </p>
              </details>
              <details data-reveal="up">
                <summary>How do I get paid?</summary>
                <p className="fr-answer">
                  We post the top three when a round ends. After {OBJECTION_HOURS} hours for
                  objections, we send ZEC to the address in your letter.
                </p>
              </details>
            </div>
          </div>
        </section>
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

function SectionHead({
  id,
  eyebrow,
  title,
  children
}: {
  id: string
  eyebrow: string
  title: string
  children: ReactNode
}) {
  return (
    <>
      <p className="eyebrow" data-reveal="up">
        {eyebrow}
      </p>
      <h2 className="h2" id={id} data-reveal="up">
        {title}
      </h2>
      <p className="sec-lede" data-reveal="up">
        {children}
      </p>
    </>
  )
}

/** The three prizes, the first one highlighted */
function Prizes() {
  return (
    <ol className="fr-prizes" aria-label="Prizes">
      {PRIZES.map(prize => (
        <li key={prize.place}>
          <img src={COIN} alt="" width={36} height={36} />
          <span className="fr-prize-place">{prize.place} prize</span>
          <span className="fr-prize-amount">
            <b>{prize.amount}</b> ZEC
          </span>
        </li>
      ))}
    </ol>
  )
}

/** The letter while a round is open, the sent card after it goes, or a note after the trial */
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
  const [sent, setSent] = useState<Round | null>(null)
  const sentTitle = useRef<HTMLHeadingElement>(null)
  const writingAgain = useRef(false)

  useEffect(() => {
    if (sent) {
      sentTitle.current?.focus()
    } else if (writingAgain.current) {
      writingAgain.current = false
      text.current?.focus()
    }
  }, [sent, text])

  if (state.phase === 'over') {
    return (
      <div className="fr-letter fr-panel spot fr-done">
        <span className="fr-done-mark">
          <Icon name="check" />
        </span>
        <h2 className="fr-dear">Thank You</h2>
        <p className="fr-done-text">
          The trial has ended, so letters are closed. See what we heard in the public review.
        </p>
        <div className="cta-row">
          <button type="button" className="btn btn-ghost" onClick={onReview}>
            Public Review
          </button>
        </div>
      </div>
    )
  }

  if (sent) {
    return (
      <div className="fr-letter fr-panel spot fr-done">
        <span className="fr-done-mark">
          <Icon name="check" />
        </span>
        <h2 className="fr-dear" ref={sentTitle} tabIndex={-1}>
          Letter Sent
        </h2>
        <p className="fr-done-round">
          <span className="doto">Round {sent.number}</span>
          {roundDates(sent)}
        </p>
        <p className="fr-done-text">
          We read every letter and post a public review when the round ends. Your address and
          contact stay private.
        </p>
        <div className="cta-row">
          <button
            type="button"
            className="btn"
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
          <button type="button" className="btn btn-ghost" onClick={onReview}>
            About the Public Review
          </button>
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
      <p className="fr-problem" id={`${id}-${field}-problem`}>
        {problems[field]}
      </p>
    ) : null
  const describedBy = (field: LetterField) =>
    problems[field] ? `${id}-${field}-problem` : undefined

  return (
    <form className="fr-letter fr-panel spot" onSubmit={submit} noValidate>
      <div className="fr-letter-top">
        <div>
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
        </div>
        <Prizes />
      </div>

      <div className="fr-prompts" role="group" aria-label="First lines">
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
        className="fr-input fr-text"
        rows={6}
        value={draft.letter}
        placeholder="Pick a first line above, or just start writing."
        aria-invalid={problems.letter ? true : undefined}
        aria-describedby={describedBy('letter')}
        onChange={event => edit('letter', event.target.value)}
      />
      {problem('letter')}

      <div className="fr-field">
        <label htmlFor={`${id}-link`}>
          Enclose a link <span>(optional)</span>
        </label>
        <input
          id={`${id}-link`}
          ref={link}
          className="fr-input"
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

      <div className="fr-pair">
        <div className="fr-field">
          <label htmlFor={`${id}-address`}>If I win, send my ZEC to</label>
          <input
            id={`${id}-address`}
            ref={address}
            className="fr-input"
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
        <div className="fr-field">
          <label htmlFor={`${id}-contact`}>
            P.S. You can reach me at <span>(optional)</span>
          </label>
          <input
            id={`${id}-contact`}
            ref={contact}
            className="fr-input"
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
        <button type="submit" className="btn" disabled={!open || sending}>
          {sending ? 'Sending…' : 'Send Letter'}
        </button>
        <p className="fr-note">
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
      <p className="fr-error" role="alert">
        {error}
      </p>
    </form>
  )
}
