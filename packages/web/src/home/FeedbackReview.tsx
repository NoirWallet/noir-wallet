/**
 * The Public Review dialog on /feedback-rewards: where each round's public review stands. While a
 * round is open its review is to be held; once the team posts it (REVIEWS in feedbackProgram.ts),
 * the round shows the review, the top three and their payouts. It never says how many letters
 * came in.
 */
import type { MouseEvent, RefObject } from 'react'
import {
  PRIZES,
  REVIEWS,
  REVIEW_TAGS,
  payoutDay,
  reviewNote,
  reviewPhase,
  roundDates,
  type Round,
  type RoundReview
} from './feedbackProgram'
import { Icon } from './Icon'

/** Clicks on the dimmed page around the dialog close it */
function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target === event.currentTarget) event.currentTarget.close()
}

export function PublicReview({
  dialog,
  rounds,
  now,
  onWrite,
  onClose
}: {
  dialog: RefObject<HTMLDialogElement | null>
  rounds: readonly Round[]
  now: Date
  onWrite: () => void
  onClose: () => void
}) {
  // The rounds that have started, newest first; before the first one, just that one
  const started = rounds.filter(round => round.start <= now).reverse()
  const shown = started.length > 0 ? started : rounds.slice(0, 1)
  return (
    <dialog
      ref={dialog}
      className="fr-review"
      tabIndex={-1}
      aria-labelledby="fr-review-title"
      onClick={closeOnBackdrop}
      onClose={onClose}
    >
      <div className="fr-review-in">
        <p className="eyebrow">Community Feedback Rewards</p>
        <h2 className="fr-review-title" id="fr-review-title">
          Public Review
        </h2>
        <p className="fr-review-lede">
          We read every letter. When a round ends, we share our review here.
        </p>
        {shown.length === 0 ? (
          <p className="fr-review-note">Round dates are coming soon.</p>
        ) : (
          shown.map(round => (
            <ReviewRound
              key={round.number}
              round={round}
              review={REVIEWS.find(review => review.round === round.number)}
              now={now}
              onWrite={onWrite}
            />
          ))
        )}
        <button
          type="button"
          className="fr-close"
          aria-label="Close"
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" />
        </button>
      </div>
    </dialog>
  )
}

function ReviewRound({
  round,
  review,
  now,
  onWrite
}: {
  round: Round
  review: RoundReview | undefined
  now: Date
  onWrite: () => void
}) {
  const phase = reviewPhase(round, review, now)
  const title = `fr-review-round-${round.number}`
  return (
    <section className="fr-review-round" aria-labelledby={title}>
      <div className="fr-review-head">
        <h3 id={title}>Round {round.number}</h3>
        <span className={`fr-tag is-${phase}`}>
          <i aria-hidden="true" />
          {REVIEW_TAGS[phase]}
        </span>
        <span className="fr-review-dates">{roundDates(round)}</span>
      </div>
      <p className="fr-review-note">{reviewNote(round, review, now)}</p>
      {review && <ReviewBody review={review} />}
      {phase === 'open' && (
        <button type="button" className="btn btn-sm fr-review-write" onClick={onWrite}>
          Write a Letter
        </button>
      )}
    </section>
  )
}

function ReviewBody({ review }: { review: RoundReview }) {
  const winners = [...review.winners].sort((a, b) => a.place - b.place)
  return (
    <div className="fr-review-body">
      {review.summary.map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
      {winners.length > 0 && (
        <ol className="fr-review-winners" aria-label="Winners">
          {winners.map(winner => {
            const prize = PRIZES[winner.place - 1]
            return (
              <li key={winner.place}>
                <p className="fr-review-prize">
                  <b>{prize.amount}</b> ZEC · {prize.place} prize
                </p>
                <blockquote>“{winner.quote}”</blockquote>
                <p className="fr-review-paid">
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
