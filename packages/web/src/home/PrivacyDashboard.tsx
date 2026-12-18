/**
 * /BN254Monitor: the BN254 Security Monitor for Privacy Assets. How much value is private, how much of it rests on BN254 or on
 * BLS12-381, which assets and protocols are exposed and how far their fixes have got. The data
 * comes first; the BN254 warning and its timeline sit at the bottom. The classification is the
 * registry (privacy/registry.ts); the figures come from the privacy-data Worker on workers.dev,
 * and the snapshot saved with the site (privacy/snapshot.ts) stands in until it answers. The class table and the list share one filter state, which the
 * address keeps (?risk=bn254…) so a filtered view can be shared; the fix-progress rows open their
 * entry in the list.
 */
import './privacy-dashboard.css'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { PRIVACY } from '../seo'
import { prefersReducedMotion, useReveals } from './motion'
import { PqReadiness } from './PqReadiness'
import {
  addressQuery,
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
  type Row,
  type View,
  viewFromAddress
} from './privacy/dataset'
import {
  formatAgo,
  formatChange,
  formatDay,
  formatMoment,
  formatNetFlow,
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
const MARKET_URL = 'https://noir-privacy-data.aidai524.workers.dev/api/privacy'
const REFRESH_MS = 5 * 60_000
/** Rows the list shows before "Show all" */
const FIRST_ROWS = 20
/** Entries in the fix-progress holdings chart */
const HOLDING_BARS = 10
/** What the "All" tab shows; each class tab shows its own note from labels.ts */
const ALL_NOTE = 'Every privacy coin, shielded pool and privacy protocol we track.'
const NAMES: ReadonlyMap<string, string> = new Map(REGISTRY.map(entry => [entry.id, entry.name]))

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

/** Risk text colour: red and amber for the two curves under a warning, muted tints for the
 classes still being confirmed or out of play, plain for the rest */
const RISK_TONES: Readonly<Record<RiskClass, string>> = {
  bn254: 'is-bn254',
  'bls12-381': 'is-bls',
  review: 'is-review',
  frozen: 'is-frozen',
  other: 'is-plain'
}

function riskTone(risk: RiskClass): string {
  return RISK_TONES[risk]
}

function Change({ value }: { value: number | null }) {
  const tone = value === null ? 'pd-na' : value >= 0.05 ? 'pd-up' : value <= -0.05 ? 'pd-down' : ''
  return <span className={tone}>{formatChange(value)}</span>
}

function PageTitle({ dataset, now }: { dataset: Dataset; now: number }) {
  return (
    <section className="wrap-n pd-title" aria-labelledby="pd-title">
      <h1 id="pd-title">
        BN254 Security Monitor for <span className="pd-nb">Privacy Assets</span>
      </h1>
      <p className="pd-alert">
        On {formatDay(ADVISORY.date)} the {ADVISORY.publisher} said BN254 should be treated as
        insecure. <a href="#bn254-warning">What it said</a>
      </p>
      <p className="pd-updated">
        {dataset.stale ? <span className="pd-stale">Stale data · </span> : null}
        {dataset.updatedAt
          ? `Updated ${formatAgo(dataset.updatedAt, now).replace(/^Just now$/, 'just now')}`
          : 'No figures yet'}{' '}
        · DefiLlama, CoinGecko, ZecStats · <a href="#methodology">How we count</a>
      </p>
    </section>
  )
}

/** The headline figures, the share of each class as one bar, and the classes, which filter the list */
function Exposure({
  dataset,
  risk,
  onPick
}: {
  dataset: Dataset
  risk: RiskClass | 'all'
  onPick: (risk: RiskClass) => void
}) {
  const bn254 = segmentOf(dataset, 'bn254')
  const describe = dataset.segments
    .map(
      s => `${RISKS[s.risk].label} ${formatUsd(s.value)}, ${formatShare(shareOf(dataset, s.value))}`
    )
    .join('; ')
  return (
    <section className="wrap-n pd-exposure" aria-label="Exposure">
      <div className="pd-figures">
        <div>
          <p className="pd-k">Total privacy assets</p>
          <p className="pd-v">{formatUsd(dataset.total)}</p>
        </div>
        <div>
          <p className="pd-k">On BN254</p>
          <p className="pd-v is-bn254">{formatUsd(bn254.value)}</p>
          <p className="pd-s">
            {formatShare(shareOf(dataset, bn254.value))} of the total, {projects(bn254.count)}
          </p>
        </div>
      </div>
      <div className="pd-bar" role="img" aria-label={`Private value by class: ${describe}`}>
        {dataset.segments.map(segment =>
          segment.value > 0 ? (
            <span
              key={segment.risk}
              className={risk !== 'all' && risk !== segment.risk ? 'is-dim' : undefined}
              style={{ flexGrow: segment.value, background: RISKS[segment.risk].color }}
            />
          ) : null
        )}
      </div>
      <table className="pd-classes">
        <thead>
          <tr>
            <th scope="col">Class</th>
            <th scope="col" className="pd-num">
              Entries
            </th>
            <th scope="col" className="pd-num">
              Value
            </th>
            <th scope="col" className="pd-num">
              Share
            </th>
          </tr>
        </thead>
        <tbody>
          {dataset.segments.map(segment => (
            <tr key={segment.risk} className={risk === segment.risk ? 'is-on' : undefined}>
              <th scope="row">
                <button
                  type="button"
                  className={riskTone(segment.risk)}
                  aria-pressed={risk === segment.risk}
                  title={RISKS[segment.risk].note}
                  onClick={() => onPick(segment.risk)}
                >
                  {RISKS[segment.risk].label}
                </button>
              </th>
              <td className="pd-num">{segment.count}</td>
              <td className="pd-num">{formatUsd(segment.value)}</td>
              <td className="pd-num">{formatShare(shareOf(dataset, segment.value))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

const NET_FLOW_NOTE =
  'Token balances on the last DefiLlama daily figure before the advisory (6 Dec 2026, 00:00 UTC) against balances now, at today’s prices. Out: more withdrawn than deposited; in: more deposited than withdrawn.'

function NetFlowCell({ netWithdrawn }: { netWithdrawn: number | null }) {
  const flow = formatNetFlow(netWithdrawn)
  const tone = flow.direction === 'out' ? ' is-out' : flow.direction === 'in' ? ' is-in' : ''
  return <td className={`pd-num${tone}`}>{flow.text}</td>
}

function FixProgressSection({
  progress,
  onOpen,
  onShowAll
}: {
  progress: FixProgress
  onOpen: (id: string) => void
  onShowAll: () => void
}) {
  const bars = progress.rows.filter(row => row.counted).slice(0, HOLDING_BARS)
  const largest = Math.max(1, ...bars.map(row => row.value ?? 0))
  const filled = progress.counts.filter(item => item.count > 0)
  return (
    <section className="wrap-n pd-sec pd-fix" aria-labelledby="pd-fix-title">
      <h2 id="pd-fix-title" className="pd-h2">
        Fix progress
      </h2>
      <p className="pd-sub">
        {progress.rows.length} entries rely on BN254, holding {formatUsd(progress.value)}.{' '}
        {progress.resolved === 0
          ? 'None has moved off it yet.'
          : `${projects(progress.resolved)} no longer rely on it.`}
      </p>
      <ul className="pd-counts">
        {filled.map(item => (
          <li key={item.status} title={MITIGATIONS_SHOWN[item.status].note}>
            <b>{item.count}</b> {MITIGATIONS_SHOWN[item.status].label.toLowerCase()}
          </li>
        ))}
      </ul>
      <table className="pd-holdings">
        <thead>
          <tr>
            <th scope="col">Project</th>
            <th scope="col" className="pd-num" colSpan={2}>
              Funds behind a BN254 proof
            </th>
            <th scope="col" className="pd-num" title={NET_FLOW_NOTE}>
              Net flow since EF advisory
            </th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {bars.map(row => {
            const status = mitigationOf(row.entry)
            return (
              <tr key={row.entry.id}>
                <th scope="row">
                  <button type="button" onClick={() => onOpen(row.entry.id)}>
                    {row.entry.name}
                  </button>
                </th>
                <td className="pd-hold-track" aria-hidden="true">
                  <span
                    style={{ width: `${Math.max(((row.value ?? 0) / largest) * 100, 0.6)}%` }}
                  />
                </td>
                <td className="pd-num">{formatUsd(row.value)}</td>
                <NetFlowCell netWithdrawn={row.netWithdrawn} />
                <td
                  className={status === 'migration-required' ? 'is-bn254' : 'is-plain'}
                  title={MITIGATIONS_SHOWN[status].note}
                >
                  {MITIGATIONS_SHOWN[status].label}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {progress.rows.length > bars.length ? (
        <button type="button" className="pd-link" onClick={onShowAll}>
          All {progress.rows.length} in the list
        </button>
      ) : null}
    </section>
  )
}

/** The warning itself and how tracked projects answered that day, at the bottom of the page */
function Bn254Warning() {
  return (
    <section
      id="bn254-warning"
      className="wrap-n pd-sec pd-warning"
      aria-labelledby="pd-warning-title"
    >
      <h2 id="pd-warning-title" className="pd-h2">
        The BN254 warning
      </h2>
      <div className="pd-warning-grid">
        <div className="pd-advisory">
          <p className="pd-advisory-meta">
            {ADVISORY.publisher}, <time dateTime={ADVISORY.date}>{formatDay(ADVISORY.date)}</time>
          </p>
          <blockquote>
            BN254 is now to be treated as insecure, even against attackers without quantum
            computers. Ethereum itself, and ETH and tokens in ordinary wallets, are not affected.
          </blockquote>
          <a href={ADVISORY.url} target="_blank" rel="noopener noreferrer">
            Read the advisory
          </a>
        </div>
        <div>
          <p className="pd-k">That day, times in UTC</p>
          <ol className="pd-timeline">
            {TIMELINE.map(item => (
              <li key={item.url}>
                <time dateTime={item.at}>{item.at.slice(11, 16)}</time>
                <span>
                  <b>{item.who}</b>
                  {item.what}{' '}
                  <a href={item.url} target="_blank" rel="noopener noreferrer">
                    Source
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

function PostCard({ post, stance }: { post: Post; stance: Stance }) {
  return (
    <article className="pd-post">
      <p className="pd-post-by">
        <b>{post.author}</b> @{post.handle},{' '}
        <time dateTime={post.date}>{formatDay(post.date)}</time>
        {' · '}
        {STANCE_LABELS[stance]}
      </p>
      <p className="pd-post-text">{post.text}</p>
      <a href={post.url} target="_blank" rel="noopener noreferrer">
        View on X
      </a>
    </article>
  )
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
    <li className={`pd-fact is-${state}`}>
      <span>{label}</span>
      <b>{value === null ? 'Unconfirmed' : value ? 'Yes' : 'No'}</b>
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
    ? `${formatShare(row.share)} of the total`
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
            <span>Fix status</span>
            <b title={MITIGATIONS_SHOWN[entry.mitigation].note}>
              {MITIGATIONS_SHOWN[entry.mitigation].label}
            </b>
          </div>
        ) : null}
      </div>
      <div className="pd-resp">
        <p className="pd-k">Official response</p>
        {posts.length > 0 ? (
          posts.map(({ post, stance }) => <PostCard key={post.url} post={post} stance={stance} />)
        ) : (
          <p className="pd-none">No official post about BN254 linked yet.</p>
        )}
        <p className="pd-k pd-k-gap">Sources</p>
        <ul className="pd-src">
          {entry.sources.map(source => (
            <li key={source.url}>
              <a href={source.url} target="_blank" rel="noopener noreferrer">
                {source.label}
              </a>
            </li>
          ))}
          {row.source ? (
            <li>
              <a href={row.source.url} target="_blank" rel="noopener noreferrer">
                Value: {row.source.label}
                {row.source.height ? `, block ${row.source.height.toLocaleString('en-US')}` : ''}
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
          <b>{entry.name}</b>
          {sub ? <small>{sub}</small> : null}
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
        <span className={`pd-c-risk ${riskTone(entry.risk)}`}>{RISKS[entry.risk].label}</span>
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
  const missing = rows.filter(row => row.value === null).length
  const openIndex = rows.findIndex(row => row.entry.id === open)
  const everything =
    allFor === filterKey || openIndex >= FIRST_ROWS || rows.length <= FIRST_ROWS + 5
  const visible = everything ? rows : rows.slice(0, FIRST_ROWS)

  const set = (update: Partial<Filters>) => onChange(current => ({ ...current, ...update }))
  return (
    <section
      ref={sectionRef}
      id="assets"
      className="wrap-n pd-sec pd-list"
      aria-labelledby="pd-list-title"
    >
      <h2 id="pd-list-title" className="pd-h2">
        All assets and protocols
      </h2>
      <p className="pd-sub" aria-live="polite">
        {summary.count === dataset.tracked
          ? `${summary.count} entries`
          : `${summary.count} of ${dataset.tracked} entries`}
        , {formatUsd(summary.value)}
        {missing > 0
          ? `. ${missing} without a verifiable balance ${missing === 1 ? 'shows' : 'show'} N/A.`
          : '.'}
      </p>
      <div className="pd-filters">
        <div className="pd-chips" role="group" aria-label="Risk class">
          {(['all', ...RISK_CLASSES] as const).map(key => (
            <button
              key={key}
              type="button"
              className={`pd-chip${key === 'all' ? '' : ` ${riskTone(key)}`}${
                filters.risk === key ? ' is-on' : ''
              }`}
              aria-pressed={filters.risk === key}
              onClick={() => set({ risk: key })}
            >
              {key === 'all' ? 'All' : RISKS[key].label}
              <span>{key === 'all' ? dataset.tracked : segmentOf(dataset, key).count}</span>
            </button>
          ))}
        </div>
        <p className="pd-tab-note" aria-live="polite">
          {filters.risk === 'all' ? ALL_NOTE : RISKS[filters.risk].note}
        </p>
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
        <ul className="pd-table">
          <li className="pd-row pd-th" aria-hidden="true">
            <span>Asset or protocol</span>
            <span>Chain</span>
            <span className="pd-num">Private value</span>
            <span className="pd-num">24h</span>
            <span className="pd-proof">Proof system</span>
            <span>Curve</span>
            <span>Class</span>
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
        <div className="pd-empty">
          <p>No asset or protocol matches these filters.</p>
          <button type="button" className="pd-link" onClick={() => onChange(() => NO_FILTERS)}>
            Reset all
          </button>
        </div>
      )}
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
    },
    market.flows && {
      name: 'DefiLlama',
      href: 'https://defillama.com/',
      what: 'BN254 protocols’ token balances, for net withdrawals',
      fetchedAt: market.flows.fetchedAt
    }
  ].filter(source => source !== null)
  return (
    <section id="methodology" className="wrap-n pd-sec pd-method" aria-labelledby="pd-method-title">
      <h2 id="pd-method-title" className="pd-h2">
        How we count
      </h2>
      <div className="pd-method-body">
        <h3>The total</h3>
        <p>
          Privacy coins such as Monero and Zano count at full market cap. Zcash counts its shielded
          pools only, each with its own cryptography; transparent ZEC is public. For coins where
          privacy is an option, such as Litecoin MWEB and Dash, only the private part counts.
          Privacy DeFi counts the assets held in its pools, not governance tokens or volume.
        </p>
        <h3>The classes</h3>
        <p>
          An entry is classed by the cryptography that secures its funds, per version, chain and
          pool. Curve dependency, fund security and privacy are judged separately. Running on
          Ethereum, or on a chain that signs blocks with BLS12-381, is not exposure by itself. A
          class changes only once an upgrade is live and verified.
        </p>
        <h3>Net flow</h3>
        <p>
          For each BN254 protocol on DefiLlama, token balances on its last daily figure before the
          EF advisory (6 Dec 2026, 00:00 UTC) less its balances now, at today’s prices, so price
          moves do not count as withdrawals. Out means more was withdrawn than deposited; in, the
          reverse.
        </p>
        <h3>Gaps and duplicates</h3>
        <p>
          Wrapped, bridged and aggregated assets count once. {dataset.valued} of {dataset.tracked}{' '}
          entries have a verifiable balance; the other {dataset.tracked - dataset.valued} show N/A
          and stay out of every total.
        </p>
        <h3>Sources</h3>
        <p>
          Prices refresh every 5 minutes, TVL and pool balances every 15, net flows every hour.
          Classifications are checked against each project’s own sources, and every figure keeps its
          source and the time it was read.
        </p>
        <ul className="pd-sources">
          {sources.map(source => (
            <li key={source.what}>
              <a href={source.href} target="_blank" rel="noopener noreferrer">
                {source.name}
              </a>
              , {source.what}, read {formatAgo(source.fetchedAt, now).toLowerCase()}
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

const VIEWS: readonly (readonly [View, string])[] = [
  ['bn254', 'BN254 security'],
  ['pq', 'Post-quantum readiness']
]
const PQ_TITLE = 'Post-Quantum Readiness · Noir Wallet'

/** The two tabs at the top; each shows its own part of the page */
function Tabs({ view, onPick }: { view: View; onPick: (view: View) => void }) {
  return (
    <div className="wrap-n pd-tabs" role="tablist" aria-label="Monitor">
      {VIEWS.map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="tab"
          id={`pd-tab-${key}`}
          aria-selected={view === key}
          aria-controls={`pd-view-${key}`}
          className={view === key ? 'is-on' : undefined}
          onClick={() => onPick(key)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

export default function PrivacyDashboard() {
  useReveals()
  const market = useMarket()
  const now = useNow()
  const dataset = useMemo(() => buildDataset(REGISTRY, market, now), [market, now])
  const progress = useMemo(() => fixProgress(dataset), [dataset])
  const [filters, setFilters] = useState<Filters>(() => filtersFromQuery(window.location.search))
  const listRef = useRef<HTMLElement>(null)
  // A link to a row (/BN254Monitor#railgun) opens it; the rankings open rows the same way
  const [open, setOpen] = useState<string | null>(() => {
    const id = decodeURIComponent(window.location.hash.slice(1))
    return NAMES.has(id) ? id : null
  })
  const [scrollTo, setScrollTo] = useState<{ id: string; smooth: boolean } | null>(() =>
    open ? { id: open, smooth: false } : null
  )
  // ?view=pq or #post-quantum opens the post-quantum tab; a link to a row stays on BN254
  const [view, setView] = useState<View>(() =>
    open ? 'bn254' : viewFromAddress(window.location.search, window.location.hash)
  )
  const pickView = (next: View) => {
    if (next === view) return
    setView(next)
    // The new tab starts at its top, and the address drops a row or section it no longer shows
    const { pathname } = window.location
    window.history.replaceState(
      window.history.state,
      '',
      `${pathname}${addressQuery(next, filters)}`
    )
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' })
  }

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
    return () => {
      document.title = previous
    }
  }, [])
  useEffect(() => {
    document.title = view === 'pq' ? PQ_TITLE : PRIVACY.title
  }, [view])

  useEffect(() => {
    const { pathname, search, hash } = window.location
    const query = addressQuery(view, filters)
    if (query !== search)
      window.history.replaceState(window.history.state, '', `${pathname}${query}${hash}`)
  }, [view, filters])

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
        <Tabs view={view} onPick={pickView} />
        {/* Both tabs stay rendered, so each keeps its filters, open rows and scroll reveals */}
        <div
          id="pd-view-bn254"
          role="tabpanel"
          aria-labelledby="pd-tab-bn254"
          hidden={view !== 'bn254'}
        >
          <PageTitle dataset={dataset} now={now} />
          <Exposure dataset={dataset} risk={filters.risk} onPick={toggle} />
          <FixProgressSection
            progress={progress}
            onOpen={openRow}
            onShowAll={() => show('bn254')}
          />
          <AssetList
            dataset={dataset}
            filters={filters}
            onChange={setFilters}
            sectionRef={listRef}
            open={open}
            onToggle={toggleRow}
          />
          <Bn254Warning />
          <Methodology dataset={dataset} market={market} now={now} />
        </div>
        <div id="pd-view-pq" role="tabpanel" aria-labelledby="pd-tab-pq" hidden={view !== 'pq'}>
          <PqReadiness market={market} now={now} />
        </div>
      </main>
      <SiteFooter statue={false} />
    </>
  )
}
