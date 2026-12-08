/**
 * What the feedback program's two pages share: the letter page (FeedbackRewards.tsx) and the
 * public review (FeedbackReview.tsx). Their look is in feedback-rewards.css, on top of the site's
 * base styles (site.css).
 */
import './site.css'
import './feedback-rewards.css'
import { useEffect, useState } from 'react'
import { IMG, SOCIAL } from './content'
import { BUG_BOUNTY_URL, FIRST_ROUND_START, PRIZES, roundsFrom } from './feedbackProgram'
import { Icon } from './Icon'
import { docsLinkProps, walletLinkProps } from './walletStore'

export const ROUNDS = roundsFrom(FIRST_ROUND_START)
export const REVIEW_PATH = '/feedback-rewards/review'
export const LETTER_PATH = '/feedback-rewards'

// The 3D coin the campaign uses (108 × 108)
export const COIN = '/shield-and-win/zec-coin.png'
export const TELEGRAM_URL = SOCIAL.find(link => link.name === 'telegram')!.href
const X_URL = SOCIAL.find(link => link.name === 'x')!.href

/** The time now, refreshed every `ms` milliseconds */
export function useNow(ms: number): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), ms)
    return () => window.clearInterval(timer)
  }, [ms])
  return now
}

/** Sets the tab's title while the page is open */
export function usePageTitle(title: string) {
  useEffect(() => {
    const previous = document.title
    document.title = title
    return () => {
      document.title = previous
    }
  }, [title])
}

export function FeedbackHeader({ page }: { page: 'letter' | 'review' }) {
  return (
    <header className="fb-head">
      <div className="fb-wrap fb-head-row">
        <a className="brand" href="/" aria-label="Noir Wallet home page">
          <img src={IMG.logo} alt="" />
          <span>Noir Wallet</span>
        </a>
        <nav className="fb-head-links" aria-label="Feedback program">
          <a href={REVIEW_PATH} aria-current={page === 'review' ? 'page' : undefined}>
            Public review
          </a>
          <a {...walletLinkProps}>Install Noir</a>
        </nav>
      </div>
    </header>
  )
}

export function FeedbackFooter() {
  return (
    <footer className="fb-foot">
      <div className="fb-wrap fb-foot-row">
        <a {...docsLinkProps}>Docs</a>
        <a href={X_URL} target="_blank" rel="noopener noreferrer">
          X
        </a>
        <a href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer">
          Telegram
        </a>
        {BUG_BOUNTY_URL && (
          <a href={BUG_BOUNTY_URL} target="_blank" rel="noopener noreferrer">
            <Icon name="bug" />
            HackenProof bug bounty
          </a>
        )}
      </div>
    </footer>
  )
}

/** The three prizes as postage stamps, the first one larger */
export function Stamps() {
  return (
    <ol className="fb-stamps" aria-label="Prizes">
      {PRIZES.map(prize => (
        <li key={prize.place} className="fb-stamp">
          <span className="fb-stamp-name">{prize.place} prize</span>
          <span className="fb-stamp-art">
            <img src={COIN} alt="" />
          </span>
          <span className="fb-stamp-value">
            <b>{prize.amount}</b> ZEC
          </span>
        </li>
      ))}
    </ol>
  )
}
