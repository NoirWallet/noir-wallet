/**
 * /feedback-rewards/review: the public review of each round. While a round is open its card says
 * the review is to be held; once the team posts the review (REVIEWS in feedbackProgram.ts), the
 * card shows it, with the top three and their payouts. It never says how many letters came in.
 */
import { FEEDBACK_REVIEW } from '../seo'
import {
  PRIZES,
  REVIEWS,
  REVIEW_TAGS,
  payoutDay,
  reviewNote,
  reviewPhase,
  type Round,
  type RoundReview
} from './feedbackProgram'
import {
  FeedbackFooter,
  FeedbackHeader,
  LETTER_PATH,
  ROUNDS,
  Stamps,
  useNow,
  usePageTitle
} from './FeedbackParts'

export default function FeedbackReview() {
  usePageTitle(FEEDBACK_REVIEW.title)
  const now = useNow(60_000)
  // The rounds that have started, newest first; before the first one, just that one
  const started = ROUNDS.filter(round => round.start <= now).reverse()
  const shown = started.length > 0 ? started : ROUNDS.slice(0, 1)
  return (
    <>
      <FeedbackHeader page="review" />
      <main className="fb">
        <section className="fb-hero" aria-labelledby="fb-title">
          <div className="fb-wrap">
            <h1 id="fb-title">Public review</h1>
            <p className="fb-lede">
              We read every letter. When a round ends, we share our review here.
            </p>
          </div>
        </section>
        <div className="fb-wrap fb-reviews">
          {shown.length === 0 && <p className="fb-lede">Round dates are coming soon.</p>}
          {shown.map(round => (
            <ReviewCard
              key={round.number}
              round={round}
              review={REVIEWS.find(review => review.round === round.number)}
              now={now}
            />
          ))}
        </div>
      </main>
      <FeedbackFooter />
    </>
  )
}

function ReviewCard({
  round,
  review,
  now
}: {
  round: Round
  review: RoundReview | undefined
  now: Date
}) {
  const phase = reviewPhase(round, review, now)
  const title = `fb-round-${round.number}`
  return (
    <article className="fb-letter fb-review" aria-labelledby={title}>
      <div className="fb-letter-top is-review">
        <div>
          <h2 className="fb-dear" id={title}>
            Round {round.number}
          </h2>
          <p className={`fb-tag is-${phase}`}>{REVIEW_TAGS[phase]}</p>
        </div>
        <Stamps />
      </div>
      {review && <ReviewBody review={review} />}
      <div className="fb-letter-foot">
        <p>{reviewNote(round, review, now)}</p>
        {(phase === 'open' || phase === 'upcoming') && (
          <a className="fb-button" href={`${LETTER_PATH}#letter`}>
            Write a letter
          </a>
        )}
      </div>
    </article>
  )
}

function ReviewBody({ review }: { review: RoundReview }) {
  const winners = [...review.winners].sort((a, b) => a.place - b.place)
  return (
    <div className="fb-review-body">
      {review.summary.map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
      {winners.length > 0 && (
        <ol className="fb-winners" aria-label="Winners">
          {winners.map(winner => {
            const prize = PRIZES[winner.place - 1]
            return (
              <li key={winner.place}>
                <p className="fb-winner-prize">
                  {prize.place} prize · {prize.amount} ZEC
                </p>
                <blockquote>{winner.quote}</blockquote>
                <p className="fb-winner-paid">
                  {winner.paid === null ? (
                    'Paid after the objection period'
                  ) : (
                    <>
                      Paid {payoutDay(winner.paid)}
                      {winner.tx && (
                        <>
                          {' · '}
                          <a href={winner.tx} target="_blank" rel="noopener noreferrer">
                            Transaction
                          </a>
                        </>
                      )}
                    </>
                  )}
                </p>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
