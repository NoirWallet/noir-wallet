/**
 * /PQAI, the quantum tracker: where each chain stands on post-quantum signing, what Noir supports
 * and what to do today. The first board and the rows below it cover Noir's chains; the groups and
 * the list cover the whole market. A chain opens in a side panel (PqChainPanel.tsx) with its own
 * address, /PQAI#chain-zcash. The page was a tab of the BN254 monitor at first; moved.ts brings the
 * old links here.
 *
 * Where each chain stands is ours, checked by hand against its own sources
 * (privacy/pq-notes.ts, privacy/pq-others.ts). Whether Quantum-Safe ZEC is on in Noir is live, from
 * the privacy-data Worker.
 */
import './pq-readiness.css'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { openPage } from '../navigate'
import { BN254, QUANTUM } from '../seo'
import { MonitorTabs } from './MonitorTabs'
import { useReveals } from './motion'
import { PqChainPanel, type PanelChain } from './PqChainPanel'
import { PqIcon, type PqIconName } from './PqIcons'
import { PqList, type ListFilter } from './PqList'
import { Coin } from './PqLogos'
import { Identity, Meter } from './PqMarks'
import { PqWaves } from './PqWaves'
import { MARKET_URL } from './privacy/address'
import { formatDayFirst } from './privacy/format'
import { quantumSafeZec, readBonsai, type QuantumSafeZec } from './privacy/pq'
import { MARKET_GROUPS, PQ_MARKET, isNoirChain, statusLine } from './privacy/pq-market'
import {
  NOIR_PQ,
  PQ_CHAINS,
  PQ_CHECKED,
  PQ_UPCOMING,
  SOON_PQ,
  SWAP_PQ,
  checkedOn,
  isAhead,
  type PqChain
} from './privacy/pq-notes'
import {
  PQ_STEPS,
  STATUS_HINTS,
  STATUS_LABELS,
  chainFromHash,
  chainGroup,
  chainHash,
  type PqStatus
} from './privacy/pq-status'
import { SiteFooter, SiteHeader } from './Site'
import { docsUrlFor, walletLinkProps } from './walletStore'

const EXTERNAL = { target: '_blank', rel: 'noopener noreferrer' } as const
const GOOGLE_ESTIMATE =
  'https://research.google/blog/safeguarding-cryptocurrency-by-disclosing-quantum-vulnerabilities-responsibly/'
const DOCS_FAQ = `${docsUrlFor(typeof window === 'undefined' ? 'www.zknoir.com' : window.location.hostname)}faq/`

/** The networks the wallet lists from the start; the board links to the rest */
const BUILT_IN = NOIR_PQ.filter(chain => !SWAP_PQ.includes(chain))
const LIVE = MARKET_GROUPS.find(({ status }) => status === 'available')?.chains.length ?? 0
const CHECKED = formatDayFirst(PQ_CHECKED)

/** Opens a chain's panel; `atNoir` starts it at what Noir does */
type OpenChain = (id: string, atNoir?: boolean) => void

function rowLine(chain: PqChain, zec: QuantumSafeZec, now: number): string {
  return chain.id === 'zcash' && zec !== 'live'
    ? `Rolling out in Noir · ${chain.hint?.text}`
    : statusLine(chain, now)
}

function BoardRow({ chain, line, onOpen }: { chain: PqChain; line: string; onOpen: OpenChain }) {
  return (
    <li>
      <button
        type="button"
        className={`pq-row is-${chain.status}`}
        onClick={() => onOpen(chain.id)}
      >
        <Identity chain={chain} size={25} />
        <span className="pq-stage">{line}</span>
        <Meter status={chain.status} />
      </button>
    </li>
  )
}

/** The first screen's board: Noir's own chains */
function Board({
  zec,
  now,
  onMore,
  onOpen
}: {
  zec: QuantumSafeZec
  now: number
  onMore: () => void
  onOpen: OpenChain
}) {
  const rows = (chains: readonly PqChain[]) => (
    <ul>
      {chains.map(chain => (
        <BoardRow key={chain.id} chain={chain} line={rowLine(chain, zec, now)} onOpen={onOpen} />
      ))}
    </ul>
  )
  return (
    <div className="pq-board">
      <div className="pq-board-head">
        <h2>Chains in Noir</h2>
        <span>PQ status by chain</span>
      </div>
      <h3 className="pq-micro">Supported networks · {NOIR_PQ.length}</h3>
      {rows(BUILT_IN)}
      <button type="button" className="pq-more" onClick={onMore}>
        <span className="pq-pile">
          {SWAP_PQ.map(chain => (
            <Coin key={chain.id} id={chain.id} size={23} />
          ))}
        </span>
        <span>
          {SWAP_PQ.length} more in Noir
          <PqIcon name="right" size={14} />
        </span>
      </button>
      <h3 className="pq-micro">Planned for Noir · {SOON_PQ.length}</h3>
      {rows(SOON_PQ)}
      <p className="pq-hint">
        <PqIcon name="info" size={15} />
        Select a chain to see what you can do in Noir.
      </p>
    </div>
  )
}

function Legend() {
  return (
    <section className="pq-legend" aria-labelledby="pq-key">
      <h2 id="pq-key">What each network status means</h2>
      <ol>
        {(['none', ...PQ_STEPS] as const).map(status => (
          <li key={status} className={`is-${status}`}>
            <div>
              <Meter status={status} />
              <strong>{STATUS_LABELS[status]}</strong>
            </div>
            <p>{STATUS_HINTS[status]}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}

type Scope = 'all' | 'noir' | 'soon'

/** What Noir has done, does next and watches, above its chains' rows */
function Features({ onOpen }: { onOpen: OpenChain }) {
  return (
    <ul className="pq-features">
      <li className="pq-feature">
        <div className="pq-feature-head">
          <Coin id="zcash" size={31} />
          <h3>Zcash from day one</h3>
        </div>
        <p>
          Noir users could move ZEC to a post-quantum address the day Zcash enabled PQ signing. Noir
          2.2.1 was ready two days early.
        </p>
        <button type="button" className="pq-link" onClick={() => onOpen('zcash', true)}>
          See how to move ZEC
        </button>
      </li>
      <li className="pq-feature">
        <div className="pq-feature-head">
          <Coin id="ethereum" size={31} />
          <h3>Ethereum is next</h3>
        </div>
        <p>
          We plan to support PQ signing once Ethereum enables it. You can keep using your current
          account in Noir.
        </p>
        <button type="button" className="pq-link" onClick={() => onOpen('ethereum')}>
          Track Ethereum’s upgrade
        </button>
      </li>
      <li className="pq-feature">
        <div className="pq-feature-head">
          <PqIcon name="globe" size={30} />
          <h3>Across {PQ_CHAINS.length} networks</h3>
        </div>
        <p>
          We check each chain’s plans so you can see when you can switch and whether you’ll need a
          new address.
        </p>
      </li>
    </ul>
  )
}

function Networks({
  zec,
  now,
  scope,
  onScope,
  onOpen
}: {
  zec: QuantumSafeZec
  now: number
  scope: Scope
  onScope: (scope: Scope) => void
  onOpen: OpenChain
}) {
  const scopes: readonly (readonly [Scope, string, readonly PqChain[]])[] = [
    ['all', `All ${PQ_CHAINS.length}`, PQ_CHAINS],
    ['noir', `Supported · ${NOIR_PQ.length}`, NOIR_PQ],
    ['soon', `Planned · ${SOON_PQ.length}`, SOON_PQ]
  ]
  const shown = scopes.find(([key]) => key === scope)?.[2] ?? []
  /** Under the name: that Noir does not have the chain yet, or that its status is old */
  const note = (chain: PqChain) =>
    [
      chainGroup(chain.id) === 'soon' ? 'Planned for Noir' : '',
      checkedOn(chain.id, now).late ? 'May be out of date' : ''
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <section className="pq-block" aria-labelledby="pq-chains">
      <div className="pq-block-head">
        <div>
          <h2 id="pq-chains">Post-quantum upgrades in Noir</h2>
          <p>See where you can use PQ signing in Noir today and what we plan to support next.</p>
        </div>
        <div className="pq-filters" role="group" aria-label="Filter Noir networks">
          {scopes.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="pq-filter"
              aria-pressed={scope === key}
              onClick={() => onScope(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <Features onOpen={onOpen} />
      <ul className="pq-chains">
        {shown.map(chain => (
          <li key={chain.id}>
            <button
              type="button"
              className={`pq-row is-${chain.status}`}
              onClick={() => onOpen(chain.id)}
            >
              <Identity chain={chain} size={30} />
              {note(chain) ? <small>{note(chain)}</small> : null}
              <span className="pq-stage">{rowLine(chain, zec, now)}</span>
              <Meter status={chain.status} />
              <PqIcon name="right" size={16} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Chains a group shows before "+N more" */
const CHIPS = 12

function Group({
  status,
  onFilter,
  onOpen
}: {
  status: PqStatus
  onFilter: () => void
  onOpen: OpenChain
}) {
  const [all, setAll] = useState(false)
  const chains = MARKET_GROUPS.find(group => group.status === status)?.chains ?? []
  return (
    <div className={`is-${status}`}>
      <button type="button" className="pq-group-head" onClick={onFilter}>
        {STATUS_LABELS[status]} <b>{chains.length}</b>
      </button>
      <ul className="pq-chips">
        {chains.slice(0, all ? undefined : CHIPS).map(chain => (
          <li key={chain.id}>
            <button
              type="button"
              className={`pq-chip${isNoirChain(chain) ? ' is-noir' : ''}`}
              onClick={() => onOpen(chain.id)}
            >
              <Coin id={chain.id} size={20} />
              {chain.name}
            </button>
          </li>
        ))}
        {chains.length > CHIPS ? (
          <li>
            <button
              type="button"
              className="pq-link pq-expand"
              aria-expanded={all}
              onClick={() => setAll(open => !open)}
            >
              {all ? 'Show fewer' : `+${chains.length - CHIPS} more`}
            </button>
          </li>
        ) : null}
      </ul>
    </div>
  )
}

function Market({ now, onOpen }: { now: number; onOpen: OpenChain }) {
  const [listed, setListed] = useState(false)
  const [filter, setFilter] = useState<ListFilter>('all')
  const [query, setQuery] = useState('')
  const toggleRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // Counts up on each request, so that asking for the same group scrolls again
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    if (asked === 0) return
    toggleRef.current?.scrollIntoView({ block: 'start' })
    // On a phone the keyboard would cover the list
    if (window.matchMedia('(hover: hover)').matches)
      inputRef.current?.focus({ preventScroll: true })
  }, [asked])
  const showList = () => {
    setListed(true)
    setAsked(count => count + 1)
  }
  const showGroup = (status: PqStatus) => {
    setFilter(status)
    setQuery('')
    showList()
  }
  return (
    <section className="pq-block" aria-labelledby="pq-market">
      <h2 id="pq-market">Which chains support post-quantum signing?</h2>
      <p className="pq-explain">
        Of the {PQ_MARKET.length} chains we track, {LIVE} offer PQ signing for at least one account
        type. A green outline marks chains in Noir or on our roadmap. Select a chain to see which
        accounts qualify.
      </p>
      <div className="pq-band">
        {MARKET_GROUPS.map(({ status, chains }) =>
          chains.length > 0 ? (
            <button
              key={status}
              type="button"
              className={`is-${status}`}
              style={{ flexGrow: chains.length }}
              aria-label={`View ${chains.length} chains · ${STATUS_LABELS[status]}`}
              onClick={() => showGroup(status)}
            >
              {chains.length}
            </button>
          ) : null
        )}
      </div>
      <div className="pq-groups">
        {MARKET_GROUPS.map(({ status }) => (
          <Group key={status} status={status} onFilter={() => showGroup(status)} onOpen={onOpen} />
        ))}
      </div>
      <button
        ref={toggleRef}
        type="button"
        className="pq-secondary pq-toggle"
        aria-expanded={listed}
        aria-controls="pq-list"
        onClick={() => (listed ? setListed(false) : showList())}
      >
        <PqIcon name={listed ? 'close' : 'search'} />
        {listed ? 'Hide chain list' : `Search all ${PQ_MARKET.length} chains`}
      </button>
      <div id="pq-list" hidden={!listed}>
        {listed ? (
          <PqList
            filter={filter}
            query={query}
            now={now}
            inputRef={inputRef}
            onFilter={setFilter}
            onQuery={setQuery}
            onOpen={onOpen}
          />
        ) : null}
      </div>
    </section>
  )
}

function Action({
  icon,
  title,
  link,
  children
}: {
  icon: PqIconName
  title: string
  link: ReactNode
  children: ReactNode
}) {
  return (
    <li className="pq-action">
      <div className="pq-action-icon">
        <PqIcon name={icon} size={24} />
      </div>
      <h3>{title}</h3>
      <p>{children}</p>
      {link}
    </li>
  )
}

function Actions({ zec, onOpen }: { zec: QuantumSafeZec; onOpen: OpenChain }) {
  return (
    <section className="pq-block" aria-labelledby="pq-todo">
      <h2 id="pq-todo">What can you do today?</h2>
      <ul className="pq-actions">
        <Action
          icon="shield"
          title="Have transparent ZEC?"
          link={
            <button type="button" className="pq-link" onClick={() => onOpen('zcash', true)}>
              See how to move ZEC
            </button>
          }
        >
          Noir 2.2.1 or later lets you switch to a Quantum-Safe address
          {zec === 'live' ? '' : ' once the feature reaches your copy of Noir'}. Its balance and
          transfers are public. Check which accounts qualify before moving funds.
        </Action>
        <Action
          icon="keys"
          title="Use a fresh Bitcoin address"
          link={
            <button type="button" className="pq-link" onClick={() => onOpen('bitcoin')}>
              Track Bitcoin’s progress
            </button>
          }
        >
          A new address for each BTC payment makes transfers harder to link. Bitcoin’s post-quantum
          upgrade is still under discussion.
        </Action>
        <Action
          icon="alert"
          title="Watch for upgrade scams"
          link={
            <a className="pq-link" href={DOCS_FAQ} {...EXTERNAL}>
              Read the wallet safety FAQ
            </a>
          }
        >
          If someone asks for your recovery phrase or tells you to send funds to an “upgrade
          address,” stop. Open your wallet directly to check for updates.
        </Action>
        <Action
          icon="update"
          title="Keep Noir up to date"
          link={
            <a className="pq-link" href="/changelog">
              See what’s new in Noir
            </a>
          }
        >
          Check the release notes to see which accounts support PQ signing. Updating Noir alone
          won’t move your ZEC or change how you sign.
        </Action>
      </ul>
    </section>
  )
}

function Upcoming({ now, onOpen }: { now: number; onOpen: OpenChain }) {
  const items = PQ_UPCOMING.filter(item => isAhead(item, now))
  if (items.length === 0) return null
  return (
    <section className="pq-block" aria-labelledby="pq-upcoming">
      <h2 id="pq-upcoming">Network upgrades to watch</h2>
      <p className="pq-explain">
        These are network targets and may change. We announce wallet support separately in Noir’s
        release notes.
      </p>
      <ul className="pq-agenda">
        {items.map(({ when, chain, text }) => (
          <li key={chain + when}>
            <button type="button" className="pq-event" onClick={() => onOpen(chain)}>
              <time>{when}</time>
              <strong>
                <Coin id={chain} size={24} />
                {PQ_CHAINS.find(({ id }) => id === chain)?.name}
              </strong>
              <span>{text}</span>
              <PqIcon name="right" size={17} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const BN254_LINK = (
  <a className="pq-link" href={BN254.path} onClick={openPage}>
    Read the BN254 alert
  </a>
)

function History() {
  const events: readonly (readonly [string, ReactNode])[] = [
    [
      '2 Dec',
      'The US National Security Agency urged operators of national security systems to speed up their switch to post-quantum cryptography.'
    ],
    [
      '3 Dec',
      'Bitcoin developers, BNB Chain, Solana and Polygon outlined plans for post-quantum signatures.'
    ],
    [
      '6 Dec',
      <>
        The Ethereum Foundation warned about BN254, a separate issue for some privacy apps.{' '}
        {BN254_LINK}
      </>
    ],
    [
      '8 Dec',
      'The Ethereum Foundation backed a Q1 2027 target for optional post-quantum accounts.'
    ],
    [
      '17 Dec',
      'Zcash activated its upgrade. Noir users could switch that day. Solana moved its target to February 2027.'
    ]
  ]
  return (
    <section className="pq-block pq-history" aria-labelledby="pq-december">
      <div>
        <h2 id="pq-december">What changed in December 2026</h2>
        <p className="pq-explain">
          Noir Wallet 2.2.1 shipped on December 15, two days before Zcash enabled post-quantum
          signing.
        </p>
        <ol className="pq-milestones">
          {events.map(([day, text]) => (
            <li key={day}>
              <time>{day}</time>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </div>
      <aside className="pq-why" aria-labelledby="pq-why">
        <PqWaves place="card" />
        <h3 id="pq-why" className="pq-label">
          <PqIcon name="atom" />
          Why start now?
        </h3>
        <p>
          Your wallet signs each payment you approve. A powerful enough quantum computer could one
          day forge that signature. No known quantum computer can do this today. Networks and
          wallets are starting early to give people time to switch.
        </p>
        <a className="pq-link" href={GOOGLE_ESTIMATE} {...EXTERNAL}>
          Read Google’s research
        </a>
      </aside>
    </section>
  )
}

function Questions() {
  const items: readonly (readonly [string, ReactNode])[] = [
    [
      'What does post-quantum signing mean?',
      'When you send crypto, your wallet signs the payment to prove you approved it. Post-quantum signatures are designed to resist attacks from future quantum computers. The kind of address you use also matters. On Zcash, today’s PQ addresses are public.'
    ],
    [
      'Do I need to upgrade my wallet today?',
      'For most chains, you can keep using your wallet as usual. Check your chain above. If you hold transparent ZEC, you can already switch to a new address in Noir.'
    ],
    [
      'Does all my ZEC use PQ signing?',
      'Only ZEC at a new Quantum-Safe address uses the new signatures. Its balance and transfers are public. ZEC you keep in Shield stays private and uses the existing signing method.'
    ],
    [
      'Can I move ZEC to a Quantum-Safe address with Ledger or Keystone?',
      'You can make this transfer in Noir with an account created or restored using a recovery phrase. Ledger, Keystone and accounts imported with a private key aren’t eligible yet. Never type a hardware wallet’s recovery phrase into a browser extension.'
    ],
    [
      'Will I need a new address?',
      'It depends on the chain. Zcash requires a new transparent address. On NEAR, compatible wallets can add a post-quantum key to an existing account. Native NEAR accounts are on Noir’s roadmap.'
    ],
    [
      'Is this related to the BN254 alert?',
      <>
        The BN254 alert covers a separate issue affecting some privacy apps. It applies even without
        a quantum computer. This tracker covers changes to how wallets sign transactions.{' '}
        {BN254_LINK}
      </>
    ],
    [
      'How does Noir check each update?',
      'We review network proposals, test results and releases. Open a chain to see its sources and review date. We check Noir’s own releases separately so you can tell when an upgrade is available in the wallet.'
    ]
  ]
  return (
    <section className="pq-block pq-faq" aria-labelledby="pq-faq">
      <h2 id="pq-faq">Your questions about post-quantum wallets</h2>
      <div>
        {items.map(([question, answer], index) => (
          <details key={question} open={index === 0}>
            <summary>
              {question}
              <PqIcon name="plus" size={21} />
            </summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  )
}

function Closing({ zec }: { zec: QuantumSafeZec }) {
  return (
    <section className="pq-closing" aria-labelledby="pq-cta">
      <PqWaves place="closing" />
      <h2 id="pq-cta">
        Start with Zcash.
        <br />
        Stay ready for Ethereum.
      </h2>
      <p>
        Manage ZEC and ETH in one privacy-first wallet. Post-quantum signing is{' '}
        {zec === 'live' ? 'live' : 'rolling out'} for transparent ZEC and planned for Ethereum.
      </p>
      <a className="pq-cta" {...walletLinkProps}>
        <PqIcon name="chrome" size={20} />
        Add Noir to Chrome
      </a>
    </section>
  )
}

/** Which chain's panel is open; the address keeps it (#chain-zcash), and Back closes it */
function usePanel() {
  const [open, setOpen] = useState<{ id: string; atNoir: boolean } | null>(() => {
    const id = chainFromHash(window.location.hash)
    return id ? { id, atNoir: false } : null
  })
  useEffect(() => {
    const follow = () => {
      const id = chainFromHash(window.location.hash)
      setOpen(current =>
        id === null ? null : current?.id === id ? current : { id, atNoir: false }
      )
    }
    window.addEventListener('hashchange', follow)
    window.addEventListener('popstate', follow)
    return () => {
      window.removeEventListener('hashchange', follow)
      window.removeEventListener('popstate', follow)
    }
  }, [])
  const show = useCallback<OpenChain>((id, atNoir = false) => {
    const { history, location } = window
    const address = `${location.pathname}${location.search}${chainHash(id)}`
    // Opening the panel adds one step to the history; moving between chains in it adds none
    if (chainFromHash(location.hash)) history.replaceState(history.state, '', address)
    else history.pushState({ pqPanel: true }, '', address)
    setOpen({ id, atNoir })
  }, [])
  const close = useCallback(() => {
    setOpen(null)
    const { history, location } = window
    if (!chainFromHash(location.hash)) return
    if ((history.state as { pqPanel?: boolean } | null)?.pqPanel) history.back()
    // The page was opened at this chain, so there is nothing to go back to
    else history.replaceState(history.state, '', `${location.pathname}${location.search}`)
  }, [])
  const shown = useMemo<PanelChain | null>(() => {
    const chain = open ? PQ_MARKET.find(({ id }) => id === open.id) : undefined
    if (!chain || !open) return null
    // Previous and next stay among Noir's chains, or run through the whole market
    const set = isNoirChain(chain) ? PQ_CHAINS : PQ_MARKET
    const at = set.findIndex(({ id }) => id === chain.id)
    return {
      chain,
      previous: set[(at - 1 + set.length) % set.length],
      next: set[(at + 1) % set.length],
      atNoir: open.atNoir
    }
  }, [open])
  return { shown, show, close }
}

/** Whether Quantum-Safe ZEC is on in Noir. It has been, in every install channel, since NU8 went
 live, so the page says so until the Worker answers */
function useQuantumSafeZec(): QuantumSafeZec {
  const [zec, setZec] = useState<QuantumSafeZec>('live')
  useEffect(() => {
    const controller = new AbortController()
    fetch(MARKET_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      credentials: 'omit'
    })
      .then(response => (response.ok ? response.json() : null))
      .then((market: { bonsai?: unknown } | null) => {
        const flags = readBonsai(market?.bonsai)
        if (flags) setZec(quantumSafeZec(flags))
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])
  return zec
}

export default function PqReadiness() {
  useReveals()
  const zec = useQuantumSafeZec()
  // Dates that pass while the page is open leave it on the next visit
  const [now] = useState(() => Date.now())
  const [scope, setScope] = useState<Scope>('all')
  const { shown, show, close } = usePanel()
  useEffect(() => {
    document.title = QUANTUM.title
  }, [])

  return (
    <>
      <SiteHeader base="/" />
      <main className="pq-page">
        <MonitorTabs current={QUANTUM} />
        <section className="pq-hero" aria-labelledby="pq-title">
          <PqWaves place="hero" />
          <div className="wrap-n pq-hero-grid">
            <div className="pq-intro">
              <p className="pq-label">
                <span className="pq-pulse" />
                Noir Quantum Tracker <b>·</b> <time dateTime={PQ_CHECKED}>Updated {CHECKED}</time>
              </p>
              <h1 id="pq-title">
                Is your wallet
                <br />
                <span>quantum-ready?</span>
              </h1>
              <p className="pq-lede">
                Noir was one of the first wallets to support post-quantum (PQ) signing on Zcash.
                We’re working to bring that same day-one support to more chains, making the
                transition to post-quantum security simple for everyone.
              </p>
              <div className="pq-calls">
                <button type="button" className="pq-cta" onClick={() => show('zcash', true)}>
                  <PqIcon name="shield" size={20} />
                  See how to move ZEC
                </button>
                <a className="pq-secondary" href="#pq-market">
                  <PqIcon name="compare" size={17} />
                  Compare {PQ_MARKET.length} chains
                </a>
              </div>
              <p className="pq-notice">
                <PqIcon name="info" size={16} />
                <span>
                  Moving ZEC is optional. Balances and transfers at Quantum-Safe addresses are
                  public. ZEC you keep in Shield stays private.
                </span>
              </p>
            </div>
            <Board
              zec={zec}
              now={now}
              onMore={() => {
                setScope('noir')
                document.getElementById('pq-chains')?.scrollIntoView({ block: 'start' })
              }}
              onOpen={show}
            />
          </div>
        </section>
        <div className="wrap-n">
          <Legend />
          <Networks zec={zec} now={now} scope={scope} onScope={setScope} onOpen={show} />
          <Market now={now} onOpen={show} />
          <Actions zec={zec} onOpen={show} />
          <Upcoming now={now} onOpen={show} />
          <History />
          <Questions />
          <Closing zec={zec} />
          <p id="pq-sources" className="pq-disclaimer">
            Noir last reviewed network sources on {CHECKED}. Dates may change. This information does
            not constitute investment or security advice. This tracker never asks you to connect a
            wallet or enter a recovery phrase.
          </p>
        </div>
        <PqChainPanel shown={shown} zec={zec} now={now} onOpen={show} onClose={close} />
      </main>
      <SiteFooter statue={false} />
    </>
  )
}
