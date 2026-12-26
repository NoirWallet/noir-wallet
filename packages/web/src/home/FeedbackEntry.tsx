/**
 * The feedback program's entry on the site's other pages: an envelope in the bottom-left corner,
 * sealed with a ZEC coin. It shows only while a round is open (feedbackProgram.ts), so it goes away
 * by itself after the last one. Closing it hides it until the next round opens.
 */
import './feedback-entry.css'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { readStored, writeStored } from '../lib/storage'
import { FEEDBACK_REWARDS } from '../seo'
import { FIRST_ROUND_START, entryRound, roundsFrom } from './feedbackProgram'
import { Icon } from './Icon'

/** The round the visitor closed the entry in */
const CLOSED_KEY = 'feedback.entry-closed.v1'

const closedRound = () =>
  readStored(CLOSED_KEY, value => (typeof value === 'number' ? value : null))

/** How far the close button sticks out of the entry's top-right corner (feedback-entry.css) */
const OVERHANG = { top: 11, right: 9 }
/** The space left between the entry and the partners' band below it */
const GAP = 12

/**
 * On the home page two things pass through the corner while the page scrolls. The entry moves above
 * the partners' band where it would cover a partner's name, and steps aside while it would cover
 * the main button (small phones).
 */
function useRoom(entry: RefObject<HTMLElement | null>, round: number | null) {
  useEffect(() => {
    const box = entry.current
    const band = document.querySelector('.band')
    if (!box || !band) return
    const button = document.querySelector('.hero .cta-row .btn')
    const place = () => {
      // Where the entry rests, whatever it has moved by
      const right = box.offsetLeft + box.offsetWidth + OVERHANG.right
      const top = box.offsetTop - OVERHANG.top
      const bottom = box.offsetTop + box.offsetHeight
      const strip = band.getBoundingClientRect()
      const names = Math.min(
        ...Array.from(band.children, name => name.getBoundingClientRect().left)
      )
      const covered = names < right && strip.top < bottom && strip.bottom > top
      const lift = covered ? bottom + GAP - strip.top : 0
      const main = button?.getBoundingClientRect()
      box.style.translate = lift ? `0 ${-lift}px` : ''
      box.toggleAttribute(
        'data-aside',
        main !== undefined &&
          main.left < right &&
          main.top < bottom - lift &&
          main.bottom > top - lift
      )
    }
    place()
    // The page still settles while its fonts and pictures load and its first screen moves into place
    const settling = new ResizeObserver(place)
    settling.observe(document.body)
    band.parentElement?.addEventListener('animationend', place)
    window.addEventListener('scroll', place, { passive: true })
    window.addEventListener('resize', place)
    return () => {
      settling.disconnect()
      band.parentElement?.removeEventListener('animationend', place)
      window.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [entry, round])
}

export function FeedbackEntry() {
  const [round, setRound] = useState(() =>
    entryRound(roundsFrom(FIRST_ROUND_START), new Date(), closedRound())
  )
  const entry = useRef<HTMLElement>(null)
  useRoom(entry, round)
  if (round === null) return null
  return (
    <aside className="fe" ref={entry} aria-label="Community Feedback Rewards">
      <a className="fe-link" href={FEEDBACK_REWARDS.path}>
        <span className="fe-mail">
          <Envelope />
          <img src="/activities/shield-and-win/zec-coin.png" width={34} height={34} alt="" />
        </span>
        <span className="fe-tag">Write, win ZEC</span>
      </a>
      <button
        type="button"
        className="fe-close"
        aria-label="Hide until the next round"
        onClick={() => {
          writeStored(CLOSED_KEY, round)
          setRound(null)
        }}
      >
        <Icon name="close" />
      </button>
    </aside>
  )
}

function Envelope() {
  return (
    <svg viewBox="0 0 108 72" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="fe-body" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#f8f2e5" />
          <stop offset="1" stopColor="#e9dcc0" />
        </linearGradient>
        <linearGradient id="fe-flap" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#fffaf0" />
          <stop offset="1" stopColor="#efe4cc" />
        </linearGradient>
      </defs>
      <rect width="108" height="72" rx="5" fill="url(#fe-body)" />
      <path d="M2 70 42 34M106 70 66 34" stroke="#cdbb96" strokeWidth="1.2" strokeLinecap="round" />
      <path
        d="M1.5 3.5C2 1.5 3.5 0 5.5 0h97c2 0 3.5 1.5 4 3.5L58 42c-2.400 1.900-5.600 1.900-8 0L1.5 3.5Z"
        fill="url(#fe-flap)"
        stroke="#d6c6a4"
      />
    </svg>
  )
}
