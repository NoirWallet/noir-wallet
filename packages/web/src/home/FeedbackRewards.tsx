/**
 * /feedback-rewards: the Community Feedback Rewards page, in the home page's look. It shares the
 * header, footer, buttons and section titles with the home page (site.css); its own sections are
 * styled in feedback-rewards.css. Dates, links and the rules' data are in feedbackProgram.ts.
 */
import './feedback-rewards.css'
import { useEffect, useState, type ReactNode } from 'react'
import { openZendeskChat } from '../lib/zendesk'
import { FEEDBACK_REWARDS } from '../seo'
import { DeskNote } from './DeskNote'
import {
  BUG_BOUNTY_URL,
  EXAMPLE,
  FEEDBACK_TYPES,
  FIRST_ROUND_START,
  INVALID,
  LEADERBOARD,
  PAST_WINNERS,
  POINT_VALUES,
  PRIZES,
  REPORT_CHECKLIST,
  ROUND_COUNT,
  ROUND_POOL,
  SCORING_NOTES,
  byRank,
  countdownTarget,
  payoutDay,
  programState,
  roundSpan,
  roundStatus,
  roundsFrom,
  submitNote,
  timeLeft,
  totalPoints,
  utcMoment,
  type ProgramState,
  type TimeLeft
} from './feedbackProgram'
import { Icon } from './Icon'
import { useReveals, useSpotlight } from './motion'
import { SiteFooter, SiteHeader } from './Site'
import { docsLinkProps, walletLinkProps } from './walletStore'

// The 3D coin the campaign uses (108 × 108)
const COIN = '/shield-and-win/zec-coin.png'

const ROUNDS = roundsFrom(FIRST_ROUND_START)

/** The time now, refreshed every `ms` milliseconds */
function useNow(ms: number): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), ms)
    return () => window.clearInterval(timer)
  }, [ms])
  return now
}

function External({
  href,
  className,
  children
}: {
  href: string
  className?: string
  children: ReactNode
}) {
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <Icon name="external" className="ext" />
    </a>
  )
}

/** Opens the Zendesk support chat, where all feedback goes (its launcher sits at the bottom right). */
function ChatButton({ className, children }: { className: string; children: ReactNode }) {
  return (
    <button type="button" className={className} onClick={() => openZendeskChat()}>
      <Icon name="chat" />
      {children}
    </button>
  )
}

function Hero({ state }: { state: ProgramState }) {
  return (
    <section className="fr-hero" aria-labelledby="fr-title">
      <div className="wrap-n fr-hero-grid">
        <div>
          <p className="eyebrow" data-reveal="up">
            Community Feedback Rewards
          </p>
          <h1 id="fr-title" data-reveal="up">
            Make Noir Better. <span className="fr-nb">Earn ZEC.</span>
          </h1>
          <p className="fr-lede" data-reveal="up">
            Report bugs, share ideas, and help shape the future of private finance. Earn points and
            compete for ZEC rewards.
          </p>
          <div className="cta-row" data-reveal="up">
            {state.phase === 'live' ? (
              <ChatButton className="btn">Submit Feedback</ChatButton>
            ) : (
              <a className="btn" {...walletLinkProps}>
                <Icon name="download" />
                Install Wallet
              </a>
            )}
            <a className="btn btn-ghost" href="#scoring">
              Scoring Rules
            </a>
          </div>
        </div>
        <CurrentRound />
      </div>
    </section>
  )
}

function Countdown({ label, left }: { label: string; left: TimeLeft }) {
  const parts = [
    { value: left.days, unit: left.days === 1 ? 'Day' : 'Days' },
    { value: left.hours, unit: 'Hours' },
    { value: left.minutes, unit: 'Minutes' },
    { value: left.seconds, unit: 'Seconds' }
  ]
  return (
    <div className="fr-countdown">
      <p className="fr-label">{label}</p>
      <ol role="timer">
        {parts.map((part, index) => (
          <li key={index}>
            <b className="doto">{String(part.value).padStart(2, '0')}</b>
            <span>{part.unit}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** The round under way, or the next or the last one: its dates, the time left and its status */
function CurrentRound() {
  const now = useNow(1000)
  const state = programState(ROUNDS, now)
  const status = roundStatus(state)
  const target = countdownTarget(state)
  return (
    <aside className="fr-round fr-panel spot" aria-labelledby="fr-round-title" data-reveal="up">
      <img className="fr-coin" src={COIN} alt="" width={54} height={54} />
      <p className="fr-label" id="fr-round-title">
        Current Round
      </p>
      <div className="fr-round-name">
        <p>
          Round {state.phase === 'unscheduled' ? 1 : state.round.number}
          <span> of {ROUND_COUNT}</span>
        </p>
        <span className={`fr-tag is-${state.phase}`}>
          <i aria-hidden="true" />
          {status.tag}
        </span>
      </div>
      {target ? (
        <Countdown label={target.label} left={timeLeft(target.at, now)} />
      ) : (
        <p className="fr-countdown-off">
          {state.phase === 'over'
            ? `Closed ${utcMoment(state.round.end)}`
            : 'Dates to be announced'}
        </p>
      )}
      <dl className="fr-round-facts">
        <div>
          <dt>Round dates</dt>
          <dd>{state.phase === 'unscheduled' ? 'To be announced' : roundSpan(state.round)}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>{status.note}</dd>
        </div>
      </dl>
    </aside>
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
  children?: ReactNode
}) {
  return (
    <>
      <p className="eyebrow" data-reveal="up">
        {eyebrow}
      </p>
      <h2 className="h2" id={id} data-reveal="up">
        {title}
      </h2>
      {children && (
        <p className="sec-lede" data-reveal="up">
          {children}
        </p>
      )}
    </>
  )
}

function HowItWorks() {
  return (
    <section className="fr-sec" id="how-it-works" aria-labelledby="how-title">
      <div className="wrap-n">
        <SectionHead id="how-title" eyebrow="Take part" title="How It Works">
          Four steps from using the wallet to winning ZEC.
        </SectionHead>
        <ol className="fr-how">
          <li className="fr-panel spot" data-reveal="up">
            <span className="fr-how-no doto">01</span>
            <h3>Use the Wallet</h3>
            <p>
              Install Noir Wallet and use it as you normally would: send, receive, shield funds and
              connect to dApps.
            </p>
            <a className="fr-link" {...walletLinkProps}>
              Install Wallet
              <Icon name="external" className="ext" />
            </a>
          </li>
          <li className="fr-panel spot" data-reveal="up">
            <span className="fr-how-no doto">02</span>
            <h3>Submit Feedback</h3>
            <p>
              Report bugs and share ideas through the support chat at the bottom right of every
              page.
            </p>
            <button type="button" className="fr-link" onClick={() => openZendeskChat()}>
              Open the Chat
              <Icon name="arrow" className="ext" />
            </button>
          </li>
          <li className="fr-panel spot" data-reveal="up">
            <span className="fr-how-no doto">03</span>
            <h3>Review &amp; Points</h3>
            <p>
              The team checks each report and scores it by its real value. The leaderboard is
              updated every week on X.
            </p>
            <External className="fr-link" href={LEADERBOARD.href}>
              {LEADERBOARD.handle}
            </External>
          </li>
          <li className="fr-panel spot" data-reveal="up">
            <span className="fr-how-no doto">04</span>
            <h3>Win ZEC</h3>
            <p>When a round ends, its top three share {ROUND_POOL} ZEC.</p>
            <ol className="fr-prizes">
              {PRIZES.map(prize => (
                <li key={prize.place}>
                  <span>{prize.place}</span>
                  <span>
                    <b>{prize.amount}</b> ZEC
                  </span>
                </li>
              ))}
            </ol>
          </li>
        </ol>
      </div>
    </section>
  )
}

function Scoring() {
  const ranked = [...EXAMPLE].sort(byRank)
  const totals = ranked.map(entrant => totalPoints(entrant.counts))
  const tied = (total: number) => totals.filter(other => other === total).length > 1
  return (
    <section className="fr-sec" id="scoring" aria-labelledby="scoring-title">
      <div className="wrap-n">
        <SectionHead id="scoring-title" eyebrow="Points" title="Scoring Rules">
          Every valid report earns points for its real value to the product, and quality beats
          volume.
        </SectionHead>

        <h3 className="fr-sub" data-reveal="up">
          <span>01</span>
          Feedback Types
        </h3>
        <ul className="fr-points">
          {FEEDBACK_TYPES.map(type => (
            <li key={type.name} data-reveal="up">
              <span className="fr-pts">
                <b>{type.points}</b>
                {type.points === 1 ? ' point' : ' points'}
              </span>
              <h4>{type.name}</h4>
              <p>{type.about}</p>
            </li>
          ))}
        </ul>

        <h3 className="fr-sub" data-reveal="up">
          <span>02</span>
          How Scoring Works
        </h3>
        <div className="fr-split">
          <div>
            <ul className="fr-notes" data-reveal="up">
              {SCORING_NOTES.map(note => (
                <li key={note.title}>
                  <b>{note.title}.</b> {note.body}
                </li>
              ))}
            </ul>
            <p className="fr-order-lede" data-reveal="up">
              Each round is ranked by these rules, in order:
            </p>
            <ol className="fr-order" data-reveal="up">
              <li>Higher total points</li>
              <li>More 10-point reports</li>
              <li>More 5-point reports</li>
              <li>First to reach their final total</li>
            </ol>
            <p className="fr-fine" data-reveal="up">
              Timing comes from when our system recorded each valid report, so how fast we review
              never changes the result.
            </p>
          </div>
          <figure className="fr-example fr-panel" data-reveal="up">
            <figcaption>Example: three people tie on 25 points</figcaption>
            <div className="fr-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    {POINT_VALUES.map(value => (
                      <th scope="col" key={value}>
                        {value}
                        <span className="fr-unit"> pt{value === 1 ? '' : 's'}</span>
                      </th>
                    ))}
                    <th scope="col">Total</th>
                    <th scope="col">Rank</th>
                  </tr>
                </thead>
                <tbody>
                  {ranked.map((entrant, index) => (
                    <tr key={entrant.user} className={index < 3 ? 'is-winner' : undefined}>
                      <th scope="row">
                        <span className="fr-unit">User </span>
                        {entrant.user}
                      </th>
                      {entrant.counts.map((count, column) => (
                        <td
                          key={column}
                          className={column === 0 && tied(totals[index]) ? 'is-key' : undefined}
                        >
                          {count}
                        </td>
                      ))}
                      <td className="fr-total">{totals[index]}</td>
                      <td className="fr-rank">{index + 1}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              A, B and C all have 25 points, so 10-point reports decide: A has two, B one, C none. D
              sent the most reports (13) but ranks fourth with 23 points.
            </p>
          </figure>
        </div>

        <h3 className="fr-sub" data-reveal="up">
          <span>03</span>
          Invalid Feedback
        </h3>
        <p className="fr-sub-lede" data-reveal="up">
          These earn no points.
        </p>
        <ul className="fr-cards">
          {INVALID.map(item => (
            <li key={item.title} className="fr-panel spot" data-reveal="up">
              <span className="fr-x" aria-hidden="true">
                <Icon name="close" />
              </span>
              <h4>{item.title}</h4>
              <p>{item.body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

function PastWinners() {
  const winners = [...PAST_WINNERS].sort((a, b) => b.round - a.round || a.place - b.place)
  const first = ROUNDS[0]
  return (
    <section className="fr-sec" id="winners" aria-labelledby="winners-title">
      <div className="wrap-n">
        <SectionHead id="winners-title" eyebrow="Rewards" title="Past Winners">
          Each round’s top three and the status of their ZEC payouts.
        </SectionHead>
        <div className="fr-winners fr-panel" data-reveal="up">
          <div className="fr-scroll">
            <table className={winners.length ? undefined : 'is-empty'}>
              <thead>
                <tr>
                  <th scope="col">Round</th>
                  <th scope="col">Place</th>
                  <th scope="col">Winner</th>
                  <th scope="col">Points</th>
                  <th scope="col">Reward</th>
                  <th scope="col">Payout</th>
                </tr>
              </thead>
              <tbody>
                {winners.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="fr-empty">
                      <img src={COIN} alt="" width={44} height={44} />
                      <b>No winners yet</b>
                      <span>
                        {first
                          ? `Round 1 closes ${utcMoment(first.end)}. Its top three and their payouts will appear here once the final ranking is out.`
                          : 'Each round’s top three and their payouts will appear here once its final ranking is out.'}
                      </span>
                    </td>
                  </tr>
                ) : (
                  winners.map(winner => (
                    <tr key={`${winner.round}-${winner.place}`}>
                      <td>Round {winner.round}</td>
                      <td className={`fr-place is-${winner.place}`}>
                        {PRIZES[winner.place - 1].place}
                      </td>
                      <th scope="row">{winner.name}</th>
                      <td>{winner.points}</td>
                      <td>
                        <b>{PRIZES[winner.place - 1].amount}</b> ZEC
                      </td>
                      <td>
                        {winner.paid ? (
                          <span className="fr-paid">
                            Paid {payoutDay(winner.paid)}
                            {winner.tx && (
                              <a href={winner.tx} target="_blank" rel="noopener noreferrer">
                                View
                                <Icon name="external" className="ext" />
                              </a>
                            )}
                          </span>
                        ) : (
                          <span className="fr-pending">Pending</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  )
}

function Faq({ state }: { state: ProgramState }) {
  const note = submitNote(state)
  const items: readonly { question: string; answer: ReactNode }[] = [
    {
      question: 'How long does the program run?',
      answer: (
        <>
          <p>
            It starts as a trial of two rounds, two weeks each
            {ROUNDS.length ? ':' : ', with dates to be announced.'}
          </p>
          {ROUNDS.length > 0 && (
            <ul className="fr-dates">
              {ROUNDS.map(round => (
                <li key={round.number}>
                  <b>Round {round.number}</b> {roundSpan(round)}
                </li>
              ))}
            </ul>
          )}
          <p>
            Each round is scored on its own: points don’t carry over, and you can win in more than
            one round. After the trial, we’ll look at how it went and decide whether to continue.
          </p>
        </>
      )
    },
    {
      question: 'How do I submit feedback?',
      answer: (
        <>
          <p>
            Through our support chat, the chat button at the bottom right of this page. A good
            report includes:
          </p>
          <ul className="fr-checklist">
            {REPORT_CHECKLIST.map(item => (
              <li key={item}>
                <Icon name="check" />
                {item}
              </li>
            ))}
          </ul>
          <div className="fr-submit">
            <ChatButton className="btn">Contact Us</ChatButton>
            {note && <p className="fr-fine">{note}</p>}
          </div>
        </>
      )
    },
    {
      question: 'Who can take part, and who can win?',
      answer: (
        <p>
          Anyone in the community can take part. Noir Wallet staff and official testers aren’t
          ranked. Winners need at least one valid report; if fewer than three people qualify, the
          open places are not awarded.
        </p>
      )
    },
    {
      question: 'How are winners decided and paid?',
      answer: (
        <p>
          The team confirms whether each report is valid and what it scores; major issues, disputed
          feedback and the final top three are checked by at least two team members. When a round
          ends, we publish a preliminary ranking, and you have 48 hours to raise an objection. Once
          objections are settled, we publish the final ranking and contact the winners to send their
          ZEC.
        </p>
      )
    },
    {
      question: 'Where can I follow the leaderboard?',
      answer: (
        <p>
          It’s updated every week on X,{' '}
          <a href={LEADERBOARD.href} target="_blank" rel="noopener noreferrer">
            {LEADERBOARD.handle}
          </a>
          . It shows nicknames, valid report counts, points by type and totals, never personal
          details or issues that aren’t fixed yet.
        </p>
      )
    }
  ]
  return (
    <section className="fr-sec" id="faq" aria-labelledby="faq-title">
      <div className="wrap-n fr-split">
        <div>
          <SectionHead id="faq-title" eyebrow="Questions" title="FAQ">
            The program’s rules, staying safe, and where security issues go.
          </SectionHead>
          <div className="fr-callouts">
            <div className="fr-callout is-warn" data-reveal="up">
              <Icon name="alert" />
              <h3>Never Share Secrets</h3>
              <p>
                Never include your recovery phrase, private keys, wallet password or other sensitive
                information in feedback, screenshots or recordings. No one from Noir Wallet will
                ever ask for them.
              </p>
            </div>
            <div className="fr-callout is-security" id="security" data-reveal="up">
              <Icon name="shield" />
              <h3>Found a Security Vulnerability?</h3>
              <p>
                Issues involving fund safety, unauthorized transactions or privacy leaks must be
                reported privately through our HackenProof bug bounty. They are not part of this
                program or its ranking.
              </p>
              {BUG_BOUNTY_URL && <External href={BUG_BOUNTY_URL}>Report on HackenProof</External>}
            </div>
          </div>
        </div>
        <div className="fr-faq">
          {items.map(item => (
            <details key={item.question} data-reveal="up">
              <summary>{item.question}</summary>
              <div className="fr-answer">{item.answer}</div>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}

function Closing({ live }: { live: boolean }) {
  return (
    <section className="end fr-end" aria-labelledby="fr-end-title">
      <div className="wrap">
        <h2 id="fr-end-title" data-reveal="up">
          Every Report Makes
          <br />
          Noir Better.
        </h2>
        <div className="cta-row" data-reveal="up">
          <a className="btn" {...walletLinkProps}>
            <Icon name="download" />
            Install Wallet
          </a>
          {live ? (
            <ChatButton className="btn btn-ghost">Submit Feedback</ChatButton>
          ) : (
            <a className="btn btn-ghost" {...docsLinkProps}>
              Docs
              <Icon name="external" className="ext" />
            </a>
          )}
        </div>
        <DeskNote />
      </div>
    </section>
  )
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

  // Checked every minute, so the buttons change when a round opens or closes
  const now = useNow(60_000)
  const state = programState(ROUNDS, now)

  return (
    <>
      <SiteHeader base="/" />
      <main className="fr">
        <Hero state={state} />
        <HowItWorks />
        <Scoring />
        <PastWinners />
        <Faq state={state} />
        <Closing live={state.phase === 'live'} />
      </main>
      <SiteFooter statue={false} />
    </>
  )
}
