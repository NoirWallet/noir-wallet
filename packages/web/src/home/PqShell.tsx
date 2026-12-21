/**
 * The quantum tracker's own header and footer. They come with its design; every other page has the
 * site's (Site.tsx).
 */
import { useEffect, useRef, useState } from 'react'
import { SOCIAL } from './content'
import { PqIcon } from './PqIcons'
import { docsLinkProps, walletLinkProps } from './walletStore'

const SOCIAL_NAMES = { x: 'X', telegram: 'Telegram', github: 'GitHub' } as const

function Brand() {
  return (
    <a className="pq-brand" href="/" aria-label="Noir Wallet home page">
      <img src="/images/home/noir-logo.svg" width={36} height={36} alt="" />
      Noir Wallet
    </a>
  )
}

export function PqHeader() {
  // On small screens the links open below the bar; a click elsewhere or Esc closes them again
  const [open, setOpen] = useState(false)
  const head = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!open) return
    const click = (event: MouseEvent) => {
      if (event.target instanceof Node && !head.current?.contains(event.target)) setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('click', click)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('click', click)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <header ref={head} className="pq-head">
      <div className="pq-wrap pq-navline">
        <Brand />
        <nav id="pq-nav" className={open ? 'pq-nav is-open' : 'pq-nav'} aria-label="Site">
          <a href="/#features">Features</a>
          <a href="/#workflow">How it works</a>
          <a href="/#downloads">Downloads</a>
          <a {...docsLinkProps}>Docs</a>
        </nav>
        <a className="pq-cta is-mini" {...walletLinkProps}>
          <PqIcon name="download" size={17} />
          Get Noir Wallet
        </a>
        <button
          type="button"
          className="pq-menu"
          aria-label="Menu"
          aria-controls="pq-nav"
          aria-expanded={open}
          onClick={() => setOpen(shown => !shown)}
        >
          <PqIcon name={open ? 'close' : 'menu'} size={24} />
        </button>
      </div>
    </header>
  )
}

export function PqFooter() {
  return (
    <footer className="pq-foot">
      <div className="pq-wrap">
        <div className="pq-endline">
          <Brand />
          <nav className="pq-nav" aria-label="Noir pages">
            <a href="/zcash-wallet">Zcash Wallet</a>
            <a href="/privacy-wallet">Privacy Wallet</a>
            <a href="/BN254Monitor">BN254 Monitor</a>
            <a href="/PQAI">Quantum Tracker</a>
            <a href="/feedback">Feedback Rewards</a>
            <a href="/changelog">Release Notes v{__LATEST_RELEASE__.version}</a>
          </nav>
        </div>
        <div className="pq-endline">
          <small>© 2026 Noir Privacy Terminal. All rights reserved.</small>
          <nav className="pq-nav" aria-label="Noir on other sites">
            {SOCIAL.map(link => (
              <a key={link.name} href={link.href} target="_blank" rel="noopener noreferrer">
                {SOCIAL_NAMES[link.name]}
              </a>
            ))}
          </nav>
        </div>
      </div>
    </footer>
  )
}
