/**
 * Shield & Scratch entry on the home page: the campaign banner in the bottom-right corner. The
 * copy is part of the picture. Closing it hides it until the next visit.
 */
import './christmas-campaign-entry.css'
import { useState } from 'react'
import { CHRISTMAS } from '../seo'

const BANNER = '/activities/christmas/campaign-entry.png'
const CLOSE = '/activities/christmas/campaign-entry-close.svg'
const ALT =
  'Go Private, Scratch & Win 2 BNB. Every $44 shielded = 1 scratch code. Ends 20 Feb 2027.'

export default function ChristmasCampaignEntry({ inert }: { inert: boolean }) {
  const [closed, setClosed] = useState(false)
  if (closed) return null
  return (
    <aside className="cx-entry" inert={inert} aria-label="Shield & Scratch">
      <a className="cx-entry-link" href={CHRISTMAS.path} aria-label={ALT}>
        <img src={BANNER} width={343} height={128} alt="" />
      </a>
      <button
        type="button"
        className="cx-entry-close"
        aria-label="Hide the Shield & Scratch banner"
        onClick={() => setClosed(true)}
      >
        <img src={CLOSE} width={13.082} height={13.003} alt="" />
      </button>
    </aside>
  )
}
