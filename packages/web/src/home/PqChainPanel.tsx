/**
 * The quantum tracker's side panel for one chain: how far along it is, what changes for its
 * users, what Noir does about it, the history, what to watch and the project's own sources. The
 * words on each chain are in privacy/pq-notes.ts; a chain outside Noir has a shorter panel, from
 * privacy/pq-others.ts.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { PqIcon } from './PqIcons'
import { Identity, Meter } from './PqMarks'
import { formatDayFirst } from './privacy/format'
import type { QuantumSafeZec } from './privacy/pq'
import { ZEC_GUIDES, ZEC_LIMIT, ZEC_STEPS, chainGuide } from './privacy/pq-guide'
import { isNoirChain, listStep, stepDate, type MarketChain } from './privacy/pq-market'
import {
  SHIELDED_ZEC_STATUS,
  checkedOn,
  isAhead,
  type PqChain,
  type PqSource
} from './privacy/pq-notes'
import {
  ADDRESS_LABELS,
  PQ_STEPS,
  STATUS_LABELS,
  chainGroup,
  statusStep
} from './privacy/pq-status'
import { docsUrlFor } from './walletStore'

const EXTERNAL = { target: '_blank', rel: 'noopener noreferrer' } as const
/** The notes' own names for two facts, as the panel asks them */
const QUESTIONS: Readonly<Record<string, string>> = {
  'Keeps your address': 'Can I keep my address?',
  'Action today': 'What can I do now?'
}
const NO_ACTION = 'No change needed in Noir.'
const RELEASE_NOTES: PqSource = { label: 'Noir release notes', url: '/changelog' }

/** The notes continue a label ("Today: nothing live"); here they stand as sentences */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A guide's step, with the wallet's own words (between asterisks) in bold */
function step(text: string): ReactNode {
  return text
    .split('*')
    .map((part, index) => (index % 2 === 1 ? <strong key={index}>{part}</strong> : part))
}

function Progress({ chain }: { chain: MarketChain }) {
  const at = statusStep(chain.status)
  const label = STATUS_LABELS[chain.status]
  return (
    <>
      <h3>How far along is {chain.name}?</h3>
      <div className="pq-progress">
        <span>{at > 0 ? `Stage ${at} of 4 · ${label}` : 'No public plan found'}</span>
        <Meter status={chain.status} />
      </div>
      <ol className="pq-track">
        {PQ_STEPS.map((name, index) => (
          <li
            key={name}
            className={index + 1 === at ? 'pq-stage' : undefined}
            aria-current={index + 1 === at ? 'step' : undefined}
          >
            {STATUS_LABELS[name]}
          </li>
        ))}
      </ol>
      <p className="pq-minor">
        {chain.id === 'zcash'
          ? 'Post-quantum signing is optional. Your existing ZEC stays where it is until you choose to move it.'
          : 'This stage describes the network. Wallet support depends on your account type.'}
      </p>
    </>
  )
}

/** Zcash signs its two kinds of ZEC differently, so each gets its own status */
function ZecSplit({ chain }: { chain: PqChain }) {
  const rows = [
    ['Quantum-Safe transparent addresses', chain.status],
    ['Shielded ZEC', SHIELDED_ZEC_STATUS]
  ] as const
  return (
    <ul>
      {rows.map(([name, status]) => (
        <li key={name} className="pq-split">
          <span>{name}</span>
          <b className={`pq-stage is-${status}`}>{STATUS_LABELS[status]}</b>
        </li>
      ))}
    </ul>
  )
}

function NoirBox({ chain, zec }: { chain: MarketChain; zec: QuantumSafeZec }) {
  if (!isNoirChain(chain)) {
    return (
      <div className="pq-noirbox">
        <h3>Outside Noir</h3>
        <p>
          Noir doesn’t currently support {chain.name}. We track its progress so you can compare it
          with the networks you use.
        </p>
      </div>
    )
  }
  if (chain.id === 'zcash') {
    return (
      <div className="pq-noirbox">
        <h3>{zec === 'live' ? 'Available in Noir from day one' : 'Rolling out in Noir'}</h3>
        <p>{chain.noir}</p>
        <p className="pq-minor">The independent security review of Bonsai is still underway.</p>
      </div>
    )
  }
  const guide = chainGuide(chain.id)
  return (
    <div className="pq-noirbox">
      <h3>{chainGroup(chain.id) === 'soon' ? 'Planned for Noir' : 'In Noir · Standard signing'}</h3>
      <p>{chain.noir}</p>
      {guide ? (
        <a className="pq-link" href={docsUrlFor(window.location.hostname) + guide} {...EXTERNAL}>
          Using {chain.name} in Noir
        </a>
      ) : null}
    </div>
  )
}

function Links({ links }: { links: readonly PqSource[] }) {
  return (
    <ul className="pq-links">
      {links.map(({ label, url }) => (
        <li key={url}>
          <a href={url} {...EXTERNAL}>
            {label}
          </a>
        </li>
      ))}
    </ul>
  )
}

function ZecGuide() {
  const docs = docsUrlFor(window.location.hostname)
  return (
    <>
      <h3>How to move ZEC to a Quantum-Safe address</h3>
      <ol className="pq-steps">
        {ZEC_STEPS.map(text => (
          <li key={text}>{step(text)}</li>
        ))}
      </ol>
      <p className="pq-minor">{ZEC_LIMIT}</p>
      <h4>Zcash guides</h4>
      <Links links={ZEC_GUIDES.map(({ label, path }) => ({ label, url: docs + path }))} />
    </>
  )
}

/** One dated line of the history, or of what is still ahead */
function Entry({ date, title, text }: { date: string; title: string; text: string }) {
  return (
    <li className="pq-entry">
      <time>{date}</time>
      <strong>{title}</strong>
      <p>{text}</p>
    </li>
  )
}

/** Everything about a chain in Noir or coming to it, between its progress and its sources */
function NoirChainBody({ chain, zec, now }: { chain: PqChain; zec: QuantumSafeZec; now: number }) {
  const ahead = chain.ahead.filter(item => isAhead(item, now))
  return (
    <>
      {chain.id === 'zcash' ? <ZecSplit chain={chain} /> : null}
      <h3>What changes for you</h3>
      <p>{chain.meaning}</p>
      <p>
        <strong>Today</strong> &nbsp;{sentence(chain.today)}
      </p>
      <p>
        <strong>Next</strong> &nbsp;{sentence(chain.next)}
      </p>
      <NoirBox chain={chain} zec={zec} />
      {chain.id === 'zcash' ? <ZecGuide /> : null}
      <dl className="pq-facts">
        {chain.facts.map(([label, value]) => (
          <div key={label}>
            <dt>{QUESTIONS[label] ?? label}</dt>
            <dd>{value === 'None' ? NO_ACTION : value.replace(/^None\b/, 'Nothing')}</dd>
          </div>
        ))}
      </dl>
      {chain.done.length > 0 ? (
        <details className="pq-past">
          <summary>
            What’s changed
            <PqIcon name="plus" size={20} />
          </summary>
          <ol>
            {chain.done.map(item => (
              <Entry key={item.date + item.title} {...item} />
            ))}
          </ol>
        </details>
      ) : null}
      {ahead.length > 0 ? (
        <>
          <h3>What to watch</h3>
          <ol className="pq-entries">
            {ahead.map(({ when, title, text }) => (
              <Entry key={when + title} date={stepDate(when)} title={title} text={text} />
            ))}
          </ol>
        </>
      ) : null}
    </>
  )
}

function OtherChainBody({
  chain,
  zec,
  now
}: {
  chain: MarketChain & { readonly text: string }
  zec: QuantumSafeZec
  now: number
}) {
  const next = listStep(chain, now)
  return (
    <>
      <h3>What’s available on {chain.name}</h3>
      <p>{chain.text}</p>
      <NoirBox chain={chain} zec={zec} />
      <dl className="pq-facts">
        <div>
          <dt>Can I keep my address?</dt>
          <dd>{ADDRESS_LABELS[chain.address]}</dd>
        </div>
        <div>
          <dt>What to watch</dt>
          <dd>
            {next ? next.title : 'None announced'}
            {next ? <br /> : null}
            {next ? stepDate(next.when) : null}
          </dd>
        </div>
      </dl>
    </>
  )
}

function CopyLink({ name }: { name: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <>
      <button
        type="button"
        className="pq-square"
        aria-label={`Copy link to ${name}`}
        onClick={() => {
          navigator.clipboard.writeText(window.location.href).then(
            () => setCopied(true),
            () => undefined
          )
        }}
      >
        <PqIcon name={copied ? 'check' : 'copy'} size={19} />
      </button>
      <span className="pq-copied" role="status">
        {copied ? 'Link copied' : ''}
      </span>
    </>
  )
}

export interface PanelChain {
  readonly chain: MarketChain
  readonly previous: MarketChain
  readonly next: MarketChain
  /** Open at what Noir does, past the network's progress */
  readonly atNoir: boolean
}

export function PqChainPanel({
  shown,
  zec,
  now,
  onOpen,
  onClose
}: {
  /** The chain to show; null closes the panel */
  shown: PanelChain | null
  zec: QuantumSafeZec
  now: number
  onOpen: (id: string) => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const id = shown?.chain.id ?? null
  const atNoir = shown?.atNoir ?? false
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (id === null) {
      dialog.close()
      return
    }
    if (!dialog.open) dialog.showModal()
    closeRef.current?.focus({ preventScroll: true })
    const body = bodyRef.current
    const box = body?.querySelector('.pq-noirbox')
    if (!body) return
    body.scrollTop =
      atNoir && box ? box.getBoundingClientRect().top - body.getBoundingClientRect().top - 18 : 0
  }, [id, atNoir])

  const checked = shown ? checkedOn(shown.chain.id, now) : null
  return (
    <dialog
      ref={dialogRef}
      className="pq-panel"
      aria-labelledby="pq-panel-title"
      onClose={event => {
        // Only for Esc: closing any other way has already cleared `shown`. The event arrives late,
        // and by then another chain may have opened the panel again
        if (shown && !event.currentTarget.open) onClose()
      }}
      onClick={event => {
        // The panel's content covers it, so a click on the dialog itself is on the backdrop
        if (event.target === event.currentTarget) onClose()
      }}
    >
      {shown && checked ? (
        <>
          <div className="pq-panel-head">
            <h2 id="pq-panel-title">
              <Identity chain={shown.chain} size={38} />
            </h2>
            <CopyLink key={shown.chain.id} name={shown.chain.name} />
            <button
              ref={closeRef}
              type="button"
              className="pq-square"
              aria-label="Close"
              onClick={onClose}
            >
              <PqIcon name="close" size={23} />
            </button>
          </div>
          <div
            ref={bodyRef}
            className={`pq-panel-body is-${shown.chain.status}`}
            key={shown.chain.id}
            tabIndex={0}
          >
            <div className="pq-panel-top">
              <b className="pq-stage">{STATUS_LABELS[shown.chain.status]}</b>
              <time dateTime={checked.day}>
                {checked.late ? 'May be out of date. Last checked' : 'Last checked'}{' '}
                {formatDayFirst(checked.day)}
              </time>
            </div>
            <Progress chain={shown.chain} />
            {isNoirChain(shown.chain) ? (
              <NoirChainBody chain={shown.chain} zec={zec} now={now} />
            ) : (
              <OtherChainBody chain={shown.chain} zec={zec} now={now} />
            )}
            {shown.chain.status === 'none' ? null : (
              <p className="pq-minor">The network team may revise these targets.</p>
            )}
            <h3>Sources</h3>
            <Links
              links={
                isNoirChain(shown.chain)
                  ? [...shown.chain.sources, RELEASE_NOTES]
                  : shown.chain.sources
              }
            />
          </div>
          <div className="pq-pager">
            <button type="button" onClick={() => onOpen(shown.previous.id)}>
              <PqIcon name="left" />
              <span>
                <small>Previous chain</small>
                {shown.previous.name}
              </span>
            </button>
            <button type="button" onClick={() => onOpen(shown.next.id)}>
              <span>
                <small>Next chain</small>
                {shown.next.name}
              </span>
              <PqIcon name="right" />
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  )
}
