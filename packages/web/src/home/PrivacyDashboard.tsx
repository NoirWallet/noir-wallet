/**
 * /privacy: the Privacy Dashboard. How much value is private, how much of it rests on BN254 or on
 * BLS12-381, which assets and protocols are exposed and how far their fixes have got. The data
 * comes first; the BN254 warning and its timeline sit at the bottom. The classification is the
 * registry (privacy/registry.ts); the figures come from the privacy-data Worker at /api/privacy,
 * and the snapshot saved with the site (privacy/snapshot.ts) stands in until it answers, or where
 * it cannot (branch previews). The chart, the overview's risk figures, the legend and the list
 * share one filter state, which the address keeps (?risk=bn254…) so a filtered view can be shared;
 * the rankings open their entry in the list.
 */
import './privacy-dashboard.css'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject
} from 'react'
import { PRIVACY } from '../seo'
import { prefersReducedMotion, useReveals, useSpotlight } from './motion'
import {
  buildDataset,
  chainsOf,
  filtersFromQuery,
  filtersToQuery,
  fixProgress,
  isFiltered,
  matches,
  mitigationOf,
  NO_FILTERS,
  oneOf,
  segmentOf,
  summarize,
  type Dataset,
  type Filters,
  type FixProgress,
  type Row
} from './privacy/dataset'
import {
  formatAgo,
  formatChange,
  formatDay,
  formatMoment,
  formatShare,
  formatUsd
} from './privacy/format'
import {
  CATEGORY_LABELS,
  CURVE_LABELS,
  MITIGATIONS_SHOWN,
  RISKS,
  STANCE_LABELS,
  TECH_LABELS,
  UPGRADE_LABELS
} from './privacy/labels'
import { parseMarket } from './privacy/market'
import { POSTS } from './privacy/posts'
import { REGISTRY } from './privacy/registry'
import { MARKET_SNAPSHOT } from './privacy/snapshot'
import { TIMELINE } from './privacy/timeline'
import {
  CATEGORIES,
  CURVES,
  RISK_CLASSES,
  TECHS,
  type Entry,
  type MarketDocument,
  type Mitigation,
  type Post,
  type RiskClass,
  type Stance
} from './privacy/types'
import { SiteFooter, SiteHeader } from './Site'

const ADVISORY = {
  publisher: 'Ethereum Foundation',
  date: '2026-12-06',
  url: 'https://blog.ethereum.org/en/2026/12/06/bn254-security-warning'
}
const MARKET_URL = '/api/privacy'
const REFRESH_MS = 5 * 60_000
/** Rows the list shows before "Show all" */
const FIRST_ROWS = 20
/** Rows the affected-entries ranking shows before "Show all" */
const FIRST_AFFECTED = 12
/** Entries in the fix-progress holdings chart */
const HOLDING_BARS = 10
/** Posts the official-posts section shows before "Show all" */
const FIRST_POSTS = 6
const NAMES: ReadonlyMap<string, string> = new Map(REGISTRY.map(entry => [entry.id, entry.name]))

type Color = CSSProperties & { '--c'?: string; '--h'?: string }

/** The Worker's figures when it answers, otherwise the snapshot saved with the site */
function useMarket(): MarketDocument {
  const [market, setMarket] = useState<MarketDocument>(MARKET_SNAPSHOT)
  useEffect(() => {
    const controller = new AbortController()
    let timer = 0
    const load = () => {
      fetch(MARKET_URL, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
        credentials: 'omit'
      })
        .then(response => {
          // Without the Worker (branch previews), the address serves the site's own page
          if (!response.headers.get('content-type')?.includes('application/json')) {
            window.clearInterval(timer)
            return null
          }
          return response.ok ? response.json() : null
        })
        .then((value: unknown) => {
          const fresh = parseMarket(value)
          if (fresh) {
            setMarket(current =>
              Date.parse(fresh.generatedAt) >= Date.parse(current.generatedAt) ? fresh : current
            )
          }
        })
        .catch(() => undefined)
    }
    load()
    timer = window.setInterval(load, REFRESH_MS)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [])
  return market
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

function projects(count: number): string {
  return `${count} ${count === 1 ? 'project' : 'projects'}`
}

function shareOf(dataset: Dataset, value: number): number | null {
  return dataset.total > 0 ? value / dataset.total : null
}

const HUES = ['#2b3a55', '#3a2b55', '#553a2b', '#2b5546', '#4a2b2b', '#2b4a4a', '#45452b']

function Logo({ name }: { name: string }) {
  const letter = name.replace(/^(The |Zcash — |Pirate Chain — )/, '').slice(0, 1)
  const hue = HUES[[...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % HUES.length]
  return (
    <span className="pd-logo" style={{ '--h': hue } as Color} aria-hidden="true">
      {letter}
    </span>
  )
}

function RiskPill({ risk }: { risk: RiskClass }) {
  return (
    <span className="pd-risk" style={{ '--c': RISKS[risk].color } as Color}>
      {RISKS[risk].label}
    </span>
  )
}

function Change({ value }: { value: number | null }) {
  const tone = value === null ? 'pd-na' : value >= 0.05 ? 'pd-up' : value <= -0.05 ? 'pd-down' : ''
  return <span className={tone}>{formatChange(value)}</span>
}

function MitigationPill({ status }: { status: Mitigation }) {
  return (
    <span className="pd-status" style={{ '--c': MITIGATIONS_SHOWN[status].color } as Color}>
      {MITIGATIONS_SHOWN[status].label}
    </span>
  )
}

/** The page's own title, kept to a line: the data comes first */
function PageTitle({ dataset, now }: { dataset: Dataset; now: number }) {
  return (
    <section className="wrap-n pd-title" aria-labelledby="pd-title">
      <div>
        <p className="eyebrow">Privacy Dashboard</p>
        <h1 id="pd-title">
          Global Privacy Assets &amp; <span className="pd-nb">Cryptographic Risk</span> Monitor
        </h1>
      </div>
      <a className="pd-flag" href="#bn254-warning">
        <i aria-hidden="true" />
        BN254 security warning · {formatDay(ADVISORY.date)}
        <span>
          Details <span aria-hidden="true">↓</span>
        </span>
      </a>
      <p className="pd-updated">
        {dataset.stale ? <span className="pd-stale">Stale data</span> : null}
        {dataset.updatedAt
          ? `Updated ${formatAgo(dataset.updatedAt, now).replace(/^Just now$/, 'just now')}`
          : 'No figures yet'}{' '}
        · DefiLlama, CoinGecko, ZecStats · <a href="#methodology">How we count</a>
      </p>
    </section>
  )
}

function FixProgressSection({
  progress,
  onOpen
}: {
  progress: FixProgress
  onOpen: (id: string) => void
}) {
  const bars = progress.rows.filter(row => row.counted).slice(0, HOLDING_BARS)
  const largest = Math.max(1, ...bars.map(row => row.value ?? 0))
  const filled = progress.counts.filter(item => item.count > 0)
  return (
    <section className="wrap-n pd-fix" aria-labelledby="pd-fix-title">
      <header className="pd-head">
        <div>
          <h2 id="pd-fix-title" className="pd-h2">
            Fix Progress
          </h2>
          <p className="pd-sub">
            <b>{progress.rows.length}</b> entries rely on BN254 or BLS12-381, holding{' '}
            <b>{formatUsd(progress.value)}</b>.{' '}
            {progress.resolved === 0
              ? 'None has moved off its curve yet.'
              : `${projects(progress.resolved)} no longer rely on it.`}
          </p>
        </div>
      </header>
      <div className="pd-fix-grid">
        <div className="pd-panel pd-card">
          <p className="pd-k">Entries by fix status</p>
          <div
            className="pd-stack"
            role="img"
            aria-label={filled
              .map(item => `${MITIGATIONS_SHOWN[item.status].label}: ${item.count}`)
              .join(', ')}
          >
            {filled.map(item => (
              <span
                key={item.status}
                style={{ flexGrow: item.count, background: MITIGATIONS_SHOWN[item.status].color }}
              />
            ))}
          </div>
          <ul className="pd-fix-legend">
            {progress.counts.map(item => (
              <li key={item.status} className={item.count === 0 ? 'is-zero' : undefined}>
                <i
                  style={{ background: MITIGATIONS_SHOWN[item.status].color }}
                  aria-hidden="true"
                />
                <span>
                  <b>{MITIGATIONS_SHOWN[item.status].label}</b>
                  <small>{MITIGATIONS_SHOWN[item.status].note}</small>
                </span>
                <em>{item.count}</em>
              </li>
            ))}
          </ul>
        </div>
        <div className="pd-panel pd-card">
          <p className="pd-k">What they hold, colored by fix status</p>
          <ul className="pd-holdings">
            {bars.map(row => (
              <li key={row.entry.id}>
                <button type="button" onClick={() => onOpen(row.entry.id)}>
                  <span className="pd-hold-name">{row.entry.name}</span>
                  <span className="pd-hold-track" aria-hidden="true">
                    <span
                      style={{
                        width: `${Math.max(((row.value ?? 0) / largest) * 100, 0.6)}%`,
                        background: MITIGATIONS_SHOWN[mitigationOf(row.entry)].color
                      }}
                    />
                  </span>
                  <b>{formatUsd(row.value)}</b>
                  <span className="sr-only">
                    , {MITIGATIONS_SHOWN[mitigationOf(row.entry)].label}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="pd-foot">
            What a forged proof could reach in the worst case, before any second check.
          </p>
        </div>
      </div>
    </section>
  )
}

function AffectedEntries({
  progress,
  onOpen
}: {
  progress: FixProgress
  onOpen: (id: string) => void
}) {
  const [status, setStatus] = useState<Mitigation | 'all'>('all')
  const [all, setAll] = useState(false)
  const rows = progress.rows.filter(row => status === 'all' || mitigationOf(row.entry) === status)
  const shown = all || rows.length <= FIRST_AFFECTED + 3 ? rows : rows.slice(0, FIRST_AFFECTED)
  return (
    <section className="wrap-n pd-affected" aria-labelledby="pd-affected-title">
      <header className="pd-head">
        <div>
          <h2 id="pd-affected-title" className="pd-h2">
            Affected Entries, Ranked by Value at Risk
          </h2>
          <p className="pd-sub">
            The {progress.rows.length} entries that rely on BN254 or BLS12-381, largest first. Open
            one for what a break would allow and what the team has said.
          </p>
        </div>
      </header>
      <div className="pd-chips pd-status-chips" role="group" aria-label="Fix status">
        <button
          type="button"
          className={`pd-chip${status === 'all' ? ' is-on' : ''}`}
          aria-pressed={status === 'all'}
          onClick={() => setStatus('all')}
        >
          Any status<span>{progress.rows.length}</span>
        </button>
        {progress.counts
          .filter(item => item.count > 0)
          .map(item => (
            <button
              key={item.status}
              type="button"
              className={`pd-chip${status === item.status ? ' is-on' : ''}`}
              style={{ '--c': MITIGATIONS_SHOWN[item.status].color } as Color}
              aria-pressed={status === item.status}
              onClick={() => setStatus(item.status)}
            >
              <i aria-hidden="true" />
              {MITIGATIONS_SHOWN[item.status].label}
              <span>{item.count}</span>
            </button>
          ))}
      </div>
      <div className="pd-panel pd-ranking">
        <div className="pd-rank-row pd-rank-th" aria-hidden="true">
          <span>#</span>
          <span>Project</span>
          <span className="pd-rank-cat">Category</span>
          <span className="pd-num">Value at Risk</span>
          <span>Relies On</span>
          <span>Fix Status</span>
        </div>
        <ol>
          {shown.map(row => (
            <li key={row.entry.id}>
              <button type="button" className="pd-rank-row" onClick={() => onOpen(row.entry.id)}>
                <span className="pd-rank">{progress.rows.indexOf(row) + 1}</span>
                <span className="pd-rank-name">
                  <b>{row.entry.name}</b>
                  <small>{row.entry.chains.slice(0, 3).join(' · ')}</small>
                </span>
                <span className="pd-rank-cat">{CATEGORY_LABELS[row.entry.category]}</span>
                <span className="pd-num">
                  <span className="sr-only">Value at risk </span>
                  {row.value === null ? <span className="pd-na">N/A</span> : formatUsd(row.value)}
                </span>
                <span className="pd-rank-rel">
                  <em className="pd-curve-tag" data-r={row.entry.risk}>
                    {RISKS[row.entry.risk].label}
                  </em>
                  {row.entry.proofSystem ?? ''}
                </span>
                <span className="pd-rank-status">
                  <MitigationPill status={mitigationOf(row.entry)} />
                </span>
              </button>
            </li>
          ))}
        </ol>
        {shown.length < rows.length ? (
          <button type="button" className="pd-more" onClick={() => setAll(true)}>
            Show all {rows.length}
          </button>
        ) : null}
      </div>
    </section>
  )
}

function NotAffected({ dataset, onOpen }: { dataset: Dataset; onOpen: (id: string) => void }) {
  const rows = dataset.rows.filter(
    row => row.entry.risk === 'other' || row.entry.mitigation === 'resolved'
  )
  if (rows.length === 0) return null
  return (
    <section className="wrap-n pd-clear" aria-labelledby="pd-clear-title">
      <header className="pd-head">
        <div>
          <h2 id="pd-clear-title" className="pd-h2">
            Not Affected or Fixed
          </h2>
          <p className="pd-sub">
            {rows.length} entries checked: neither BN254 nor BLS12-381 secures their funds. Other
            risks may still exist.
          </p>
        </div>
      </header>
      <ul className="pd-clear-grid">
        {rows.map(row => (
          <li key={row.entry.id}>
            <button type="button" onClick={() => onOpen(row.entry.id)}>
              <span>
                <b>{row.entry.name}</b>
                <small>{row.entry.proofSystem ?? '—'}</small>
              </span>
              <em>{row.value === null ? 'N/A' : formatUsd(row.value)}</em>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The warning itself and how tracked projects answered that day, at the bottom of the page */
function Bn254Warning({ dataset }: { dataset: Dataset }) {
  const bn254 = segmentOf(dataset, 'bn254')
  const largest = dataset.rows.filter(row => row.entry.risk === 'bn254' && row.counted).slice(0, 2)
  return (
    <section id="bn254-warning" className="wrap-n pd-warning" aria-labelledby="pd-warning-title">
      <header className="pd-head">
        <div>
          <h2 id="pd-warning-title" className="pd-h2">
            About the BN254 Warning
          </h2>
          <p className="pd-sub">
            What the Ethereum Foundation said, and how tracked projects answered on the day.
          </p>
        </div>
      </header>
      <div className="pd-warning-grid">
        <aside className="pd-panel pd-advisory spot" aria-labelledby="pd-advisory">
          <p className="pd-label">
            <i aria-hidden="true" />
            Security warning
          </p>
          <p className="pd-advisory-curve" id="pd-advisory">
            BN254
          </p>
          <p className="pd-advisory-meta">
            {ADVISORY.publisher} · <time dateTime={ADVISORY.date}>{formatDay(ADVISORY.date)}</time>
          </p>
          <p className="pd-advisory-text">
            BN254 is now to be treated as insecure, even against attackers without quantum
            computers. Ethereum itself, and ETH and tokens in ordinary wallets, are not affected.
          </p>
          <ul>
            <li>
              {bn254.count} tracked {bn254.count === 1 ? 'project relies' : 'projects rely'} on
              BN254
            </li>
            <li>
              {formatUsd(bn254.value)} of private value,{' '}
              {formatShare(shareOf(dataset, bn254.value))} of the total
            </li>
            {largest.length > 0 ? (
              <li>
                Largest:{' '}
                {largest.map(row => `${row.entry.name} (${formatUsd(row.value)})`).join(' and ')}
              </li>
            ) : null}
          </ul>
          <a
            className="pd-advisory-link"
            href={ADVISORY.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Read the advisory <span aria-hidden="true">↗</span>
          </a>
        </aside>
        <div className="pd-panel pd-card">
          <p className="pd-k">Dec 6, 2026 · times in UTC</p>
          <ol className="pd-timeline">
            {TIMELINE.map(item => (
              <li key={item.url}>
                <time dateTime={item.at}>{item.at.slice(11, 16)}</time>
                <span>
                  <b>{item.who}</b>
                  {item.what}{' '}
                  <a href={item.url} target="_blank" rel="noopener noreferrer">
                    Source <span aria-hidden="true">↗</span>
                  </a>
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}

function Overview({
  dataset,
  now,
  risk,
  onShow
}: {
  dataset: Dataset
  now: number
  risk: RiskClass | 'all'
  onShow: (risk: RiskClass) => void
}) {
  return (
    <section className="wrap-n pd-tiles" aria-label="Overview">
      <div className="pd-tile pd-tile-total">
        <p className="pd-k">Total Private Asset Value</p>
        <p className="pd-v">{formatUsd(dataset.total)}</p>
        <p className="pd-s">Native private assets, shielded pools and privacy DeFi, counted once</p>
      </div>
      {(['bn254', 'bls12-381'] as const).map(key => {
        const segment = segmentOf(dataset, key)
        return (
          <button
            key={key}
            type="button"
            className={`pd-tile pd-tile-risk${risk === key ? ' is-on' : ''}`}
            style={{ '--c': RISKS[key].color } as Color}
            aria-pressed={risk === key}
            onClick={() => onShow(key)}
          >
            <span className="pd-k">
              <i aria-hidden="true" />
              {RISKS[key].title}
            </span>
            <span className="pd-v">{formatUsd(segment.value)}</span>
            <span className="pd-s">
              <b>{formatShare(shareOf(dataset, segment.value))}</b> of private value ·{' '}
              {projects(segment.count)}{' '}
              <span className="pd-go">
                Show <span aria-hidden="true">→</span>
              </span>
            </span>
          </button>
        )
      })}
      <div className="pd-tile">
        <p className="pd-k">Tracked Assets &amp; Protocols</p>
        <p className="pd-v">{dataset.tracked}</p>
        <p className="pd-s">
          {dataset.valued} with balance data · {dataset.tracked - dataset.valued} shown as N/A
        </p>
      </div>
      <div className="pd-tile">
        <p className="pd-k">Last Updated</p>
        <p className="pd-v pd-v-sm">
          {dataset.updatedAt ? formatAgo(dataset.updatedAt, now) : 'N/A'}
        </p>
        <p className="pd-s">
          {dataset.stale ? <span className="pd-stale">Stale data</span> : null}
          {dataset.updatedAt ? formatMoment(dataset.updatedAt) : 'No figures yet'} · prices every 5
          min, balances every 15 min
        </p>
      </div>
    </section>
  )
}

const RADIUS = 150
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

interface Hover {
  readonly risk: RiskClass
  readonly x: number
  readonly y: number
  /** Near the right edge: the tip opens to the left of the pointer */
  readonly flip: boolean
}

function Distribution({
  dataset,
  risk,
  onPick,
  onReset
}: {
  dataset: Dataset
  risk: RiskClass | 'all'
  onPick: (risk: RiskClass) => void
  onReset: () => void
}) {
  const [hover, setHover] = useState<Hover | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const track = (event: PointerEvent<SVGCircleElement>, key: RiskClass) => {
    const rect = box.current?.getBoundingClientRect()
    if (!rect) return
    const x = event.clientX - rect.left
    setHover({ risk: key, x, y: event.clientY - rect.top, flip: x > rect.width - 230 })
  }
  let start = 0
  const arcs = dataset.segments.map(segment => {
    const length = dataset.total > 0 ? (segment.value / dataset.total) * CIRCUMFERENCE : 0
    const arc = { segment, length, start }
    start += length
    return arc
  })
  const picked = risk === 'all' ? null : segmentOf(dataset, risk)
  const shown = hover ? segmentOf(dataset, hover.risk) : null
  const describe = dataset.segments
    .map(
      s => `${RISKS[s.risk].label} ${formatUsd(s.value)}, ${formatShare(shareOf(dataset, s.value))}`
    )
    .join('; ')
  return (
    <section className="wrap-n pd-panel pd-dist" aria-labelledby="pd-dist-title">
      <header className="pd-head">
        <div>
          <h2 id="pd-dist-title" className="pd-h2">
            Cryptographic Exposure Distribution
          </h2>
          <p className="pd-sub">
            Each asset counts once, under its highest risk. Pick a class to filter the list.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={risk === 'all'}
          onClick={onReset}
        >
          Reset
        </button>
      </header>
      <div className="pd-dist-grid">
        <div className="pd-donut" ref={box} onPointerLeave={() => setHover(null)}>
          <svg viewBox="0 0 400 400" role="img" aria-label={`Private value by class: ${describe}`}>
            <circle className="pd-track" cx="200" cy="200" r={RADIUS} />
            <g transform="rotate(-90 200 200)">
              {arcs.map(({ segment, length, start: offset }) =>
                length > 0 ? (
                  <circle
                    key={segment.risk}
                    className={`pd-arc${risk === segment.risk ? ' is-on' : ''}${
                      risk !== 'all' && risk !== segment.risk ? ' is-dim' : ''
                    }`}
                    cx="200"
                    cy="200"
                    r={RADIUS}
                    stroke={RISKS[segment.risk].color}
                    strokeDasharray={`${Math.max(length - 1.5, 0.75)} ${CIRCUMFERENCE}`}
                    strokeDashoffset={-offset}
                    onPointerMove={event => track(event, segment.risk)}
                    onClick={() => onPick(segment.risk)}
                  />
                ) : null
              )}
            </g>
          </svg>
          <div className="pd-center" aria-hidden="true">
            {picked ? (
              <>
                <p className="pd-c-k" style={{ '--c': RISKS[picked.risk].color } as Color}>
                  {RISKS[picked.risk].title}
                </p>
                <p className="pd-c-v is-class" style={{ '--c': RISKS[picked.risk].color } as Color}>
                  {formatUsd(picked.value)}
                </p>
                <p className="pd-c-s">
                  {formatShare(shareOf(dataset, picked.value))} of private value ·{' '}
                  {projects(picked.count)}
                </p>
              </>
            ) : (
              <>
                <p className="pd-c-k">Total Private Asset Value</p>
                <p className="pd-c-v">{formatUsd(dataset.total)}</p>
                <p className="pd-c-s">{dataset.tracked} assets &amp; protocols</p>
              </>
            )}
          </div>
          {hover && shown ? (
            <div
              className={`pd-tip${hover.flip ? ' is-flipped' : ''}`}
              style={{ left: hover.x, top: hover.y }}
              aria-hidden="true"
            >
              <p style={{ '--c': RISKS[shown.risk].color } as Color}>
                <i />
                {RISKS[shown.risk].title}
              </p>
              <b>{formatUsd(shown.value)}</b>
              <span>{formatShare(shareOf(dataset, shown.value))} of private value</span>
              <span>{projects(shown.count)}</span>
            </div>
          ) : null}
        </div>
        <ul className="pd-legend">
          {dataset.segments.map(segment => (
            <li key={segment.risk}>
              <button
                type="button"
                className={`pd-leg${risk === segment.risk ? ' is-on' : ''}${
                  risk !== 'all' && risk !== segment.risk ? ' is-dim' : ''
                }`}
                style={{ '--c': RISKS[segment.risk].color } as Color}
                aria-pressed={risk === segment.risk}
                onClick={() => onPick(segment.risk)}
              >
                <i aria-hidden="true" />
                <span className="pd-leg-n">
                  <b>{RISKS[segment.risk].label}</b>
                  <small>{RISKS[segment.risk].note}</small>
                </span>
                <span className="pd-leg-v">
                  <b>{formatUsd(segment.value)}</b>
                  <small>
                    {formatShare(shareOf(dataset, segment.value))} · {projects(segment.count)}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

function Select({
  label,
  value,
  options,
  onChange
}: {
  label: string
  /** '' or 'all' for every option */
  value: string
  options: readonly (readonly [string, string])[]
  onChange: (value: string) => void
}) {
  const all = value === '' || value === 'all'
  const picked = all ? 'All' : (options.find(([key]) => key === value)?.[1] ?? value)
  // The native select covers the whole box, so a click anywhere opens it; the box shows its value
  return (
    <label className={`pd-select${all ? '' : ' is-on'}`}>
      <span>{label}</span>
      <b aria-hidden="true">{picked}</b>
      <select value={all ? '' : value} onChange={event => onChange(event.target.value)}>
        <option value="">All</option>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
}

function chainText(chains: readonly string[]): string {
  if (chains.length === 0) return '—'
  return chains.length > 1 ? `${chains[0]} +${chains.length - 1}` : chains[0]
}

function PostCard({
  post,
  stance,
  small = false
}: {
  post: Post
  stance: Stance
  small?: boolean
}) {
  return (
    <article className={`pd-post${small ? ' is-small' : ''}`}>
      <header>
        <Logo name={post.author} />
        <span>
          <b>{post.author}</b>
          <small>
            @{post.handle} · <time dateTime={post.date}>{formatDay(post.date)}</time>
          </small>
        </span>
        <span className="pd-x" aria-hidden="true">
          𝕏
        </span>
      </header>
      <p>{post.text}</p>
      <footer>
        <span className="pd-stance" data-s={stance}>
          {STANCE_LABELS[stance]}
        </span>
        <a href={post.url} target="_blank" rel="noopener noreferrer">
          View on X <span aria-hidden="true">↗</span>
        </a>
      </footer>
    </article>
  )
}

/** An X status link's number; newer posts have larger ones */
function statusId(url: string): string {
  return /\/status\/(\d+)/.exec(url)?.[1] ?? ''
}

function postsOf(entry: Entry): { post: Post; stance: Stance }[] {
  return entry.posts.flatMap(ref => {
    const post = POSTS[ref.url]
    return post ? [{ post, stance: ref.stance }] : []
  })
}

function Flag({
  label,
  value,
  exposed
}: {
  label: string
  value: boolean | null
  exposed: boolean
}) {
  const state = value === null ? 'unknown' : value ? (exposed ? 'yes' : 'used') : 'no'
  return (
    <li className={`pd-flag is-${state}`}>
      <b>{label}</b>
      <span>{value === null ? 'Unconfirmed' : value ? 'Yes' : 'No'}</span>
    </li>
  )
}

function exposedText(row: Row): string {
  switch (row.entry.risk) {
    case 'bn254':
    case 'bls12-381':
      return row.exposed !== null ? formatUsd(row.exposed) : 'N/A'
    case 'review':
      return 'Not counted until confirmed'
    case 'frozen':
      return 'Not counted: frozen or historical'
    case 'other':
      return 'None'
  }
}

function Details({ row, id }: { row: Row; id: string }) {
  const { entry } = row
  const exposedClass = entry.risk === 'bn254' || entry.risk === 'bls12-381'
  const posts = postsOf(entry)
  const share = row.counted
    ? `${formatShare(row.share)} of private value`
    : entry.duplicateOf
      ? `Counted in ${NAMES.get(entry.duplicateOf) ?? entry.duplicateOf}`
      : 'Not counted: no verifiable balance'
  return (
    <div className="pd-detail" id={id}>
      <dl className="pd-facts">
        <div>
          <dt>Pool / Version</dt>
          <dd>{entry.pool ?? '—'}</dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>{CATEGORY_LABELS[entry.category]}</dd>
        </div>
        <div>
          <dt>Chains</dt>
          <dd>{entry.chains.join(', ') || '—'}</dd>
        </div>
        <div>
          <dt>Asset share</dt>
          <dd>{share}</dd>
        </div>
        <div>
          <dt>7D change</dt>
          <dd>
            <Change value={row.change7d} />
          </dd>
        </div>
        <div>
          <dt>Privacy technology</dt>
          <dd>{entry.tech.map(tech => TECH_LABELS[tech]).join(', ') || '—'}</dd>
        </div>
        <div>
          <dt>Upgradeability</dt>
          <dd>
            {UPGRADE_LABELS[entry.upgradeable]}
            {entry.upgradeNote ? `: ${entry.upgradeNote}` : ''}
          </dd>
        </div>
      </dl>
      <div className="pd-expo">
        <p className="pd-k">{exposedClass ? 'Why it is exposed' : 'Cryptography'}</p>
        <p className="pd-why">{entry.why}</p>
        <ul className="pd-flags">
          <Flag label="Curve dependency" value={entry.curveDependency} exposed={exposedClass} />
          <Flag label="Fund security" value={entry.fundExposure} exposed={exposedClass} />
          <Flag label="Privacy" value={entry.privacyExposure} exposed={exposedClass} />
        </ul>
        <div className="pd-expo-row">
          <span>Exposed value</span>
          <b className={exposedClass && row.exposed !== null ? 'is-exposed' : ''}>
            {exposedText(row)}
          </b>
        </div>
        {entry.mitigation ? (
          <div className="pd-expo-row">
            <span>Mitigation status</span>
            <MitigationPill status={entry.mitigation} />
          </div>
        ) : null}
      </div>
      <div className="pd-resp">
        <p className="pd-k">Official response</p>
        {posts.length > 0 ? (
          posts.map(({ post, stance }) => (
            <PostCard key={post.url} post={post} stance={stance} small />
          ))
        ) : (
          <p className="pd-none">No official post about BN254 found yet.</p>
        )}
        <p className="pd-k pd-k-gap">Sources</p>
        <ul className="pd-src">
          {entry.sources.map(source => (
            <li key={source.url}>
              <a href={source.url} target="_blank" rel="noopener noreferrer">
                {source.label} <span aria-hidden="true">↗</span>
              </a>
            </li>
          ))}
          {row.source ? (
            <li>
              <a href={row.source.url} target="_blank" rel="noopener noreferrer">
                Value: {row.source.label}
                {row.source.height
                  ? `, block ${row.source.height.toLocaleString('en-US')}`
                  : ''}{' '}
                <span aria-hidden="true">↗</span>
              </a>
            </li>
          ) : null}
        </ul>
        <p className="pd-verified">
          Classification checked {formatDay(entry.lastVerified)}
          {row.source ? ` · value read ${formatMoment(row.source.fetchedAt)}` : ''}
        </p>
      </div>
    </div>
  )
}

function AssetRow({ row, open, onToggle }: { row: Row; open: boolean; onToggle: () => void }) {
  const { entry } = row
  const detailId = `${entry.id}-details`
  const sub = [entry.symbol, entry.pool].filter(Boolean).join(' · ')
  return (
    <li id={entry.id} className={`pd-item${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="pd-row"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={onToggle}
      >
        <span className="pd-asset">
          <Logo name={entry.name} />
          <span>
            <b>{entry.name}</b>
            {sub ? <small>{sub}</small> : null}
          </span>
        </span>
        <span className="pd-chain">
          {chainText(entry.chains)}
          <span className="pd-ph-proof"> · {entry.proofSystem ?? 'proof system unknown'}</span>
        </span>
        <span className="pd-num pd-c-value">
          <span className="sr-only">Private value </span>
          {row.value === null ? <span className="pd-na">N/A</span> : formatUsd(row.value)}
        </span>
        <span className="pd-num pd-c-d1">
          <span className="sr-only">24-hour change </span>
          <Change value={row.change1d} />
        </span>
        <span className="pd-proof">{entry.proofSystem ?? '—'}</span>
        <span className="pd-curve">
          {entry.curves.map(curve => CURVE_LABELS[curve]).join(' · ')}
        </span>
        <span className="pd-c-risk">
          <RiskPill risk={entry.risk} />
        </span>
        <span className="pd-chev" aria-hidden="true" />
      </button>
      {open ? <Details row={row} id={detailId} /> : null}
    </li>
  )
}

function AssetList({
  dataset,
  filters,
  onChange,
  sectionRef,
  open,
  onToggle
}: {
  dataset: Dataset
  filters: Filters
  onChange: (update: (filters: Filters) => Filters) => void
  sectionRef: RefObject<HTMLElement | null>
  /** The entry whose details are open */
  open: string | null
  onToggle: (id: string) => void
}) {
  const filterKey = filtersToQuery(filters)
  const [allFor, setAllFor] = useState<string | null>(null)
  const chains = useMemo(() => chainsOf(dataset.rows), [dataset.rows])
  const rows = useMemo(
    () => dataset.rows.filter(row => matches(row, filters)),
    [dataset.rows, filters]
  )
  const summary = summarize(rows)
  const openIndex = rows.findIndex(row => row.entry.id === open)
  const everything =
    allFor === filterKey || openIndex >= FIRST_ROWS || rows.length <= FIRST_ROWS + 5
  const visible = everything ? rows : rows.slice(0, FIRST_ROWS)

  const set = (update: Partial<Filters>) => onChange(current => ({ ...current, ...update }))
  return (
    <section
      ref={sectionRef}
      id="assets"
      className="wrap-n pd-list"
      aria-labelledby="pd-list-title"
    >
      <header className="pd-head">
        <div>
          <h2 id="pd-list-title" className="pd-h2">
            All Privacy Assets &amp; Protocols
          </h2>
          <p className="pd-sub" aria-live="polite">
            Showing <b>{summary.count}</b>{' '}
            {filters.risk === 'all' ? 'assets & protocols' : `${RISKS[filters.risk].label} entries`}{' '}
            · <b>{formatUsd(summary.value)}</b> private value ·{' '}
            <b className="pd-exposed">{formatUsd(summary.exposed)}</b> exposed
          </p>
        </div>
      </header>
      <div className="pd-filters">
        <div className="pd-chips" role="group" aria-label="Risk class">
          {(['all', ...RISK_CLASSES] as const).map(key => (
            <button
              key={key}
              type="button"
              className={`pd-chip${filters.risk === key ? ' is-on' : ''}`}
              style={key === 'all' ? undefined : ({ '--c': RISKS[key].color } as Color)}
              aria-pressed={filters.risk === key}
              onClick={() => set({ risk: key })}
            >
              {key === 'all' ? null : <i aria-hidden="true" />}
              {key === 'all' ? 'All' : RISKS[key].label}
              <span>{key === 'all' ? dataset.tracked : segmentOf(dataset, key).count}</span>
            </button>
          ))}
        </div>
        <div className="pd-tools">
          <Select
            label="Category"
            value={filters.category}
            options={CATEGORIES.map(key => [key, CATEGORY_LABELS[key]] as const)}
            onChange={value => set({ category: oneOf(value, CATEGORIES) })}
          />
          <Select
            label="Chain"
            value={filters.chain}
            options={chains.map(chain => [chain, chain] as const)}
            onChange={value => set({ chain: value })}
          />
          <Select
            label="Curve"
            value={filters.curve}
            options={CURVES.map(key => [key, CURVE_LABELS[key]] as const)}
            onChange={value => set({ curve: oneOf(value, CURVES) })}
          />
          <Select
            label="Technology"
            value={filters.tech}
            options={TECHS.map(key => [key, TECH_LABELS[key]] as const)}
            onChange={value => set({ tech: oneOf(value, TECHS) })}
          />
          <label className="pd-search">
            <span className="sr-only">Search</span>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              value={filters.query}
              placeholder="Search name, symbol, curve or proof system"
              onChange={event => set({ query: event.target.value })}
            />
          </label>
          <button
            type="button"
            className="pd-reset"
            disabled={!isFiltered(filters)}
            onClick={() => onChange(() => NO_FILTERS)}
          >
            Reset all
          </button>
        </div>
      </div>
      {rows.length > 0 ? (
        <ul className="pd-table pd-panel">
          <li className="pd-row pd-th" aria-hidden="true">
            <span>Asset / Protocol</span>
            <span>Chain</span>
            <span className="pd-num">Private Value</span>
            <span className="pd-num">24H</span>
            <span className="pd-proof">Proof System</span>
            <span>Curve</span>
            <span>Risk Status</span>
            <span />
          </li>
          {visible.map(row => (
            <AssetRow
              key={row.entry.id}
              row={row}
              open={open === row.entry.id}
              onToggle={() => onToggle(row.entry.id)}
            />
          ))}
          {everything ? null : (
            <li>
              <button type="button" className="pd-more" onClick={() => setAllFor(filterKey)}>
                Show all {rows.length}
              </button>
            </li>
          )}
        </ul>
      ) : (
        <div className="pd-empty pd-panel">
          <p>No asset or protocol matches these filters.</p>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onChange(() => NO_FILTERS)}
          >
            Reset all
          </button>
        </div>
      )}
      <p className="pd-note">
        N/A: no verifiable balance yet. These rows are listed but never counted as $0.
      </p>
    </section>
  )
}

function OfficialPosts({ dataset }: { dataset: Dataset }) {
  const [all, setAll] = useState(false)
  // A post can belong to several rows (versions of one project); it shows once, newest first by
  // its status number
  const seen = new Set<string>()
  const items = dataset.rows
    .flatMap(row => postsOf(row.entry))
    .filter(({ post }) => !seen.has(post.url) && seen.add(post.url))
    .sort((left, right) => {
      const [a, b] = [statusId(left.post.url), statusId(right.post.url)]
      return b.length - a.length || b.localeCompare(a)
    })
  if (items.length === 0) return null
  const shown = all ? items : items.slice(0, FIRST_POSTS)
  return (
    <section className="wrap-n pd-posts" aria-labelledby="pd-posts-title">
      <header className="pd-head">
        <div>
          <h2 id="pd-posts-title" className="pd-h2">
            What projects are saying about BN254
          </h2>
          <p className="pd-sub">
            Official posts from the projects’ own X accounts, newest first. Each one also shows in
            its project’s row above.
          </p>
        </div>
      </header>
      <div className="pd-post-grid">
        {shown.map(({ post, stance }) => (
          <PostCard key={post.url} post={post} stance={stance} />
        ))}
      </div>
      {items.length > shown.length ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm pd-more-posts"
          onClick={() => setAll(true)}
        >
          Show all {items.length} posts
        </button>
      ) : null}
    </section>
  )
}

function Methodology({
  dataset,
  market,
  now
}: {
  dataset: Dataset
  market: MarketDocument
  now: number
}) {
  const sources = [
    market.defillama && {
      name: 'DefiLlama',
      href: 'https://defillama.com/',
      what: 'protocol TVL',
      fetchedAt: market.defillama.fetchedAt
    },
    market.coingecko && {
      name: 'CoinGecko',
      href: 'https://www.coingecko.com/',
      what: 'prices and market caps',
      fetchedAt: market.coingecko.fetchedAt
    },
    market.zecstats && {
      name: 'ZecStats.org',
      href: 'https://zecstats.org/',
      what: `Zcash pool balances at block ${market.zecstats.height.toLocaleString('en-US')} (CC BY 4.0)`,
      fetchedAt: market.zecstats.fetchedAt
    }
  ].filter(source => source !== null)
  return (
    <section id="methodology" className="wrap-n pd-method" aria-labelledby="pd-method-title">
      <header className="pd-head">
        <div>
          <h2 id="pd-method-title" className="pd-h2">
            Methodology &amp; Data Sources
          </h2>
          <p className="pd-sub">
            Every privacy token, shielded pool and privacy protocol we track, valued in US dollars
            and grouped by the cryptography that keeps it safe.
          </p>
        </div>
      </header>
      <div className="pd-method-grid">
        <div>
          <h3>What counts as private value</h3>
          <ul>
            <li>
              <b>Private by default</b> (Monero, Zano…): circulating supply × price. An estimate,
              not contract TVL.
            </li>
            <li>
              <b>Optional privacy</b> (Zcash, Firo, Litecoin…): only the shielded balance × price,
              never the whole market cap.
            </li>
            <li>
              <b>Privacy DeFi</b>: the assets the protocol holds in its pools. No governance tokens,
              no volume.
            </li>
          </ul>
        </div>
        <div>
          <h3>How exposure is classified</h3>
          <ul>
            <li>
              By the cryptography that actually secures the funds, per version, chain and pool.
            </li>
            <li>Curve dependency, fund security and privacy are judged apart.</li>
            <li>
              Running on Ethereum, or on a chain that signs blocks with BLS12-381, is not exposure
              by itself.
            </li>
          </ul>
        </div>
        <div>
          <h3>No double counting, no guessing</h3>
          <ul>
            <li>Wrapped, bridged and aggregated assets are counted once.</li>
            <li>Unknown balances show N/A and stay out of every total.</li>
            <li>A class changes only after an upgrade is live and verified.</li>
          </ul>
        </div>
        <div>
          <h3>Sources and updates</h3>
          <ul>
            <li>Prices every 5 minutes; TVL and pool balances every 15 minutes.</li>
            <li>Classifications are checked by the team against each project’s own sources.</li>
            <li>Every figure keeps its source and the time it was read.</li>
          </ul>
        </div>
      </div>
      <div className="pd-sources">
        <p className="pd-k">Figures on this page</p>
        <ul>
          {sources.map(source => (
            <li key={source.name}>
              <a href={source.href} target="_blank" rel="noopener noreferrer">
                {source.name}
              </a>
              : {source.what}, read {formatAgo(source.fetchedAt, now).toLowerCase()}
            </li>
          ))}
        </ul>
        <p>
          {dataset.valued} of {dataset.tracked} entries have a verifiable figure; the other{' '}
          {dataset.tracked - dataset.valued} show N/A and are left out of every total.
        </p>
      </div>
    </section>
  )
}

export default function PrivacyDashboard() {
  useReveals()
  useSpotlight()
  const market = useMarket()
  const now = useNow()
  const dataset = useMemo(() => buildDataset(REGISTRY, market, now), [market, now])
  const progress = useMemo(() => fixProgress(dataset), [dataset])
  const [filters, setFilters] = useState<Filters>(() => filtersFromQuery(window.location.search))
  const listRef = useRef<HTMLElement>(null)
  // A link to a row (/privacy#railgun) opens it; the rankings open rows the same way
  const [open, setOpen] = useState<string | null>(() => {
    const id = decodeURIComponent(window.location.hash.slice(1))
    return NAMES.has(id) ? id : null
  })
  const [scrollTo, setScrollTo] = useState<{ id: string; smooth: boolean } | null>(() =>
    open ? { id: open, smooth: false } : null
  )

  // Runs after the list has rendered the opened row
  useEffect(() => {
    if (!scrollTo) return
    document.getElementById(scrollTo.id)?.scrollIntoView({
      behavior: scrollTo.smooth && !prefersReducedMotion() ? 'smooth' : 'instant',
      block: 'start'
    })
    setScrollTo(null)
  }, [scrollTo])

  const openRow = (id: string) => {
    const row = dataset.rows.find(item => item.entry.id === id)
    // The list shows every row, so a filter that hides this one is cleared first
    if (row && !matches(row, filters)) setFilters(NO_FILTERS)
    setOpen(id)
    setScrollTo({ id, smooth: true })
    const { pathname, search } = window.location
    window.history.replaceState(window.history.state, '', `${pathname}${search}#${id}`)
  }
  const toggleRow = (id: string) => setOpen(current => (current === id ? null : id))

  useEffect(() => {
    const previous = document.title
    document.title = PRIVACY.title
    return () => {
      document.title = previous
    }
  }, [])

  useEffect(() => {
    const { pathname, search, hash } = window.location
    const query = filtersToQuery(filters)
    if (query !== search)
      window.history.replaceState(window.history.state, '', `${pathname}${query}${hash}`)
  }, [filters])

  const toggle = (risk: RiskClass) =>
    setFilters(current => ({ ...current, risk: current.risk === risk ? 'all' : risk }))
  const show = (risk: RiskClass) => {
    setFilters(current => ({ ...current, risk }))
    listRef.current?.scrollIntoView({
      behavior: prefersReducedMotion() ? 'instant' : 'smooth',
      block: 'start'
    })
  }

  return (
    <>
      <SiteHeader base="/" />
      <main className="pd">
        <PageTitle dataset={dataset} now={now} />
        <Overview dataset={dataset} now={now} risk={filters.risk} onShow={show} />
        <Distribution
          dataset={dataset}
          risk={filters.risk}
          onPick={toggle}
          onReset={() => setFilters(current => ({ ...current, risk: 'all' }))}
        />
        <FixProgressSection progress={progress} onOpen={openRow} />
        <AffectedEntries progress={progress} onOpen={openRow} />
        <AssetList
          dataset={dataset}
          filters={filters}
          onChange={setFilters}
          sectionRef={listRef}
          open={open}
          onToggle={toggleRow}
        />
        <NotAffected dataset={dataset} onOpen={openRow} />
        <OfficialPosts dataset={dataset} />
        <Bn254Warning dataset={dataset} />
        <Methodology dataset={dataset} market={market} now={now} />
      </main>
      <SiteFooter statue={false} />
    </>
  )
}
