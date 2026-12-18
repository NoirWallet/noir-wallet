/**
 * /BN254Monitor's post-quantum tab (?view=pq): where Noir already signs with
 * post-quantum keys, then how far each chain has got in replacing its elliptic-curve signatures,
 * on PQ Tracker's eight parts. Every chain PQ Tracker follows is listed, Noir's first, then those
 * coming soon, with the few we grade ourselves among the rest and marked as checked by Noir; a
 * filter and a search narrow the list, and a chain opens to what works today, where it is heading,
 * its next milestone and its sources. The stages, the corrections, our own entries and the rules
 * for Noir's own status are in privacy/pq.ts; the figures come with the rest of the market
 * document, and the snapshot saved with the site stands in until the privacy-data Worker answers.
 */
import { useMemo, useState } from 'react'
import { formatAgo, formatDay } from './privacy/format'
import {
  METRIC_LABELS,
  NU8_EXPECTED,
  NU8_HEIGHT,
  PQTRACKER_CHAINS,
  STAGE_LABELS,
  ZIP_2005_URL,
  addOwnChains,
  applyOverrides,
  evmAccounts,
  furthestStage,
  groupChains,
  isPqStale,
  matchesPqSearch,
  partLabel,
  pqUpdatedAt,
  quantumSafeZec,
  schemeFamilies,
  stageStep,
  type PqScope,
  type QuantumSafeZec
} from './privacy/pq'
import { BONSAI_SNAPSHOT, PQ_SNAPSHOT } from './privacy/pq-snapshot'
import {
  PQ_METRICS,
  PQ_STAGES,
  type BonsaiFlags,
  type MarketDocument,
  type PqChain,
  type PqData,
  type PqMetric,
  type PqPart
} from './privacy/types'

/** Schemes a row names before "+N" */
const SCHEMES_SHOWN = 2

const SCOPES: readonly (readonly [PqScope, string])[] = [
  ['all', 'All'],
  ['noir', 'In Noir'],
  ['soon', 'Coming soon']
]

const ZEC_TAG: Readonly<Record<QuantumSafeZec, string>> = {
  'before-nu8': 'With NU8',
  'switching-on': 'Coming',
  'rolling-out': 'Rolling out',
  live: 'Live'
}

const WHAT_IT_DOES =
  'send ZEC to a Bonsai address, which only a hash-based Bonsai signature can spend, or move your ZEC there.'

function zcashText(status: QuantumSafeZec, bonsai: BonsaiFlags): string {
  const height = NU8_HEIGHT.toLocaleString('en-US')
  switch (status) {
    case 'before-nu8':
      return `Quantum-Safe ZEC in Noir 2.2.0: ${WHAT_IT_DOES} On Mainnet once NU8 activates at block ${height}, expected ${formatDay(NU8_EXPECTED)}.`
    case 'switching-on':
      return `NU8 is live on Mainnet. Quantum-Safe ZEC in Noir 2.2.0 comes next: ${WHAT_IT_DOES}`
    case 'rolling-out':
      return bonsai.nonStore
        ? `Quantum-Safe ZEC is on in Noir 2.2.0 installed outside the Chrome Web Store: ${WHAT_IT_DOES} Chrome Web Store installs get it next.`
        : `Quantum-Safe ZEC is on in Noir 2.2.0 from the Chrome Web Store: ${WHAT_IT_DOES} Other installs get it next.`
    case 'live':
      return `Quantum-Safe ZEC in Noir 2.2.0: ${WHAT_IT_DOES} On Mainnet since NU8 activated at block ${height}.`
  }
}

/** 'A', 'A and B', 'A, B and C' */
function names(chains: readonly PqChain[]): string {
  const all = chains.map(chain => chain.name)
  return all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

/** Where each stage leaves an EVM chain's accounts, in a phrase that takes the chains' names */
function evmPhrase(part: PqPart, many: boolean): string {
  switch (part) {
    case 'default':
    case 'mainnet':
      return `${many ? 'take' : 'takes'} post-quantum account signatures on Mainnet, which Noir does not use yet`
    case 'public-testnet':
      return `${many ? 'run' : 'runs'} post-quantum accounts on a public testnet`
    case 'devnet':
      return `${many ? 'run' : 'runs'} post-quantum accounts only on devnets so far`
    case 'draft-spec':
      return `${many ? 'have' : 'has'} a draft specification`
    default:
      return `${many ? 'are' : 'is'} at research`
  }
}

function evmText(data: PqData): string {
  const stages = evmAccounts(data)
    .map(({ part, chains }) => `${names(chains)} ${evmPhrase(part, chains.length > 1)}`)
    .join('; ')
  return `Noir signs with secp256k1 ECDSA, as every EVM wallet does. ${stages}.`
}

function Meter({ step, kind }: { step: number; kind?: 'follow' | 'na' }) {
  return (
    <span className={`pd-pq-meter s${step}${kind ? ` is-${kind}` : ''}`} aria-hidden="true">
      {PQ_STAGES.map((stage, index) => (
        <i key={stage} className={index < step ? 'on' : undefined} />
      ))}
    </span>
  )
}

function Part({ part, metric }: { part: PqPart; metric: PqMetric }) {
  const done = metric === 'consensus' && part === 'not-applicable'
  const na = part === 'not-applicable' && !done
  const quiet = na || part === 'follows-l1'
  return (
    <span className="pd-pq-part">
      <span className="pd-pq-k">{METRIC_LABELS[metric]}</span>
      <Meter
        step={stageStep(part, metric)}
        kind={part === 'follows-l1' ? 'follow' : na ? 'na' : undefined}
      />
      <span
        className={done ? 'pd-pq-st is-done' : quiet ? 'pd-pq-st is-quiet' : 'pd-pq-st'}
        title={partLabel(part, metric)}
      >
        {partLabel(part, metric)}
      </span>
    </span>
  )
}

function Schemes({ chain }: { chain: PqChain }) {
  const schemes = schemeFamilies(chain.schemes)
  const extra = schemes.length - SCHEMES_SHOWN
  if (schemes.length === 0) return <span className="pd-pq-none">No scheme named yet</span>
  return (
    <>
      {schemes.slice(0, SCHEMES_SHOWN).join(', ')}
      {extra > 0 ? <span className="pd-pq-none"> +{extra}</span> : null}
    </>
  )
}

/** What a chain opens to: what works today, where it is heading, the milestone and the sources */
function ChainDetails({ chain, own, id }: { chain: PqChain; own: boolean; id: string }) {
  return (
    <div className="pd-pq-detail" id={id}>
      <div>
        <p className="pd-k">Usable today</p>
        <p>{chain.usable ?? 'PQ Tracker has no note on this yet.'}</p>
        <p className="pd-k pd-k-gap">Direction</p>
        <p>{chain.direction ?? 'PQ Tracker has no note on this yet.'}</p>
      </div>
      <div>
        <p className="pd-k">Next milestone</p>
        <p>
          <b>{chain.next.label ?? chain.next.date ?? 'No date set'}</b>
          {chain.next.label ? ` · ${chain.next.date ?? 'No date set'}` : null}
        </p>
        {chain.next.deliverable ? <p>{chain.next.deliverable}</p> : null}
        <p className="pd-k pd-k-gap">Post-quantum schemes</p>
        <p>{chain.schemes.length > 0 ? chain.schemes.join(', ') : 'None named yet'}</p>
      </div>
      <div>
        <p className="pd-k">Sources</p>
        <ul className="pd-src">
          {chain.sources.map(source => (
            <li key={source.url}>
              <a href={source.url} target="_blank" rel="noopener noreferrer">
                {source.label}
              </a>
              {source.date ? <span className="pd-pq-none"> · {formatDay(source.date)}</span> : null}
            </li>
          ))}
          {own ? null : (
            <li>
              <a href={`${PQTRACKER_CHAINS}${chain.id}/`} target="_blank" rel="noopener noreferrer">
                Every source on PQ Tracker
              </a>
            </li>
          )}
        </ul>
        <p className="pd-verified">
          Checked by {own ? 'Noir' : 'PQ Tracker'} {formatDay(chain.checked)}
          {own ? `. PQ Tracker does not list ${chain.name} yet.` : null}
        </p>
      </div>
    </div>
  )
}

function ChainRow({
  chain,
  own,
  open,
  onToggle
}: {
  chain: PqChain
  /** Whether the entry is ours, not PQ Tracker's */
  own: boolean
  open: boolean
  onToggle: () => void
}) {
  const detailId = `pq-${chain.id}-details`
  return (
    <li className={`pd-pq-item${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="pd-pq-row"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={onToggle}
      >
        <span className="pd-pq-chain">
          <b>{chain.name}</b>
          <small>
            {chain.symbol} · {chain.layer} · Furthest: {STAGE_LABELS[furthestStage(chain)]}
            {own ? ' · Checked by Noir' : null}
          </small>
          <small className="pd-pq-scheme">
            <Schemes chain={chain} />
          </small>
        </span>
        <span className="pd-pq-parts">
          {PQ_METRICS.map(metric => (
            <Part key={metric} part={chain.parts[metric]} metric={metric} />
          ))}
        </span>
        <span className="pd-pq-next">
          <span className="pd-pq-k">Next milestone</span>
          {chain.next.label ? (
            <>
              <b>{chain.next.label}</b>
              <small>{chain.next.date ?? 'No date set'}</small>
            </>
          ) : (
            <b>{chain.next.date ?? 'No date set'}</b>
          )}
        </span>
        <span className="pd-chev" aria-hidden="true" />
      </button>
      {open ? <ChainDetails chain={chain} own={own} id={detailId} /> : null}
    </li>
  )
}

export function PqReadiness({ market, now }: { market: MarketDocument; now: number }) {
  const [scope, setScope] = useState<PqScope>('all')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const { data: corrected, applied } = applyOverrides(market.pq ?? PQ_SNAPSHOT)
  const { data, added } = addOwnChains(corrected)
  const bonsai = market.bonsai ?? BONSAI_SNAPSHOT
  const zcash = quantumSafeZec(market.zecstats?.height ?? null, bonsai)
  const { noir, soon, other } = groupChains(data)
  const groups = useMemo(
    () =>
      [
        { title: 'In Noir', chains: noir, scopes: ['all', 'noir'] },
        { title: 'Coming soon to Noir', chains: soon, scopes: ['all', 'soon'] },
        { title: 'Other chains', chains: other, scopes: ['all'] }
      ]
        .filter(group => group.scopes.includes(scope))
        .map(group => ({
          title: group.title,
          chains: group.chains.filter(chain => matchesPqSearch(chain, query))
        }))
        .filter(group => group.chains.length > 0),
    [noir, soon, other, scope, query]
  )
  const updatedAt = pqUpdatedAt(data, bonsai)
  const stale = isPqStale(updatedAt, now)
  return (
    <section id="post-quantum" className="wrap-n pd-title pd-pq" aria-labelledby="pd-pq-title">
      <h1 id="pd-pq-title">Post-Quantum Readiness</h1>
      <p className="pd-sub">
        BN254 fails today, without a quantum computer. A large quantum computer would break far
        more: the elliptic-curve signatures behind every wallet and validator on these chains,
        BLS12-381 and Pallas included. Here is how far each chain has got in replacing them, and
        where Noir already signs with post-quantum keys.
      </p>
      <p className="pd-updated">
        {stale ? <span className="pd-stale">Stale data · </span> : null}
        Updated {formatAgo(updatedAt, now).replace(/^Just now$/, 'just now')} · PQ Tracker, checked{' '}
        {formatDay(data.generatedAt)} · Noir RPC registry · <a href="#pq-sources">Sources</a>
      </p>

      <p className="pd-k pd-pq-q">Does Noir sign with post-quantum keys?</p>
      <ul className="pd-pq-answers">
        <li>
          <h3>
            Zcash <span className="pd-pq-tag is-yes">{ZEC_TAG[zcash]}</span>
          </h3>
          <p>{zcashText(zcash, bonsai)}</p>
        </li>
        <li>
          <h3>
            EVM chains <span className="pd-pq-tag is-no">Not yet</span>
          </h3>
          <p>{evmText(data)}</p>
        </li>
        <li>
          <h3>
            Shielded ZEC <span className="pd-pq-tag is-rec">Recoverable</span>
          </h3>
          <p>
            Notes in Ironwood, one of the pools Noir supports, can be recovered under a future
            post-quantum protocol (
            <a href={ZIP_2005_URL} target="_blank" rel="noopener noreferrer">
              ZIP 2005
            </a>
            ). Spending them still uses today’s curves.
          </p>
        </li>
      </ul>

      <p className="pd-pq-legend" aria-hidden="true">
        {PQ_STAGES.map((stage, index) => (
          <span key={stage}>
            <Meter step={index + 1} />
            {STAGE_LABELS[stage]}
          </span>
        ))}
      </p>

      <div className="pd-filters">
        <div className="pd-chips" role="group" aria-label="Chains">
          {SCOPES.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`pd-chip${scope === key ? ' is-on' : ''}`}
              aria-pressed={scope === key}
              onClick={() => setScope(key)}
            >
              {label}
              <span>
                {key === 'all' ? data.chains.length : key === 'noir' ? noir.length : soon.length}
              </span>
            </button>
          ))}
        </div>
        <div className="pd-tools">
          <label className="pd-search">
            <span className="sr-only">Search chains</span>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              value={query}
              placeholder="Search chain, symbol or scheme"
              onChange={event => setQuery(event.target.value)}
            />
          </label>
        </div>
      </div>

      {groups.length > 0 ? (
        groups.map(group => (
          <div key={group.title}>
            <h3 className="pd-pq-group">
              {group.title} <small>{group.chains.length}</small>
            </h3>
            <ul className="pd-pq-rows">
              {group.chains.map(chain => (
                <ChainRow
                  key={chain.id}
                  chain={chain}
                  own={added.includes(chain)}
                  open={open === chain.id}
                  onToggle={() => setOpen(current => (current === chain.id ? null : chain.id))}
                />
              ))}
            </ul>
          </div>
        ))
      ) : (
        <div className="pd-empty">
          <p>No chain matches this search.</p>
          <button
            type="button"
            className="pd-link"
            onClick={() => {
              setQuery('')
              setScope('all')
            }}
          >
            Reset
          </button>
        </div>
      )}

      <p id="pq-sources" className="pd-pq-source">
        Stages and milestones:{' '}
        <a href={PQTRACKER_CHAINS} target="_blank" rel="noopener noreferrer">
          PQ Tracker (pqtracker.xyz)
        </a>
        , checked {formatDay(data.generatedAt)}
        {stale ? <span className="pd-stale"> · Stale data</span> : null}.{' '}
        {applied.length > 0 ? (
          <>
            Corrected from primary sources:{' '}
            {applied.map((override, index) => (
              <span key={`${override.chain}-${override.part}`}>
                {index > 0 ? ', ' : null}
                <a href={override.source} target="_blank" rel="noopener noreferrer">
                  {data.chains.find(chain => chain.id === override.chain)?.name ?? override.chain}{' '}
                  {METRIC_LABELS[override.part].toLowerCase()}
                </a>
              </span>
            ))}
            .{' '}
          </>
        ) : null}
        {added.length > 0 ? (
          <>
            Added by Noir from primary sources:{' '}
            {added.map((chain, index) => (
              <span key={chain.id}>
                {index > 0 ? ', ' : null}
                <a href={chain.sources[0]?.url} target="_blank" rel="noopener noreferrer">
                  {chain.name}
                </a>
                , checked {formatDay(chain.checked)}
              </span>
            ))}
            .{' '}
          </>
        ) : null}
        Accounts: users can move funds to post-quantum signatures through their wallets. Consensus:
        validators sign with post-quantum keys. Noir’s own status follows its RPC registry and the
        Zcash chain. Information only, not investment or security advice.
      </p>
    </section>
  )
}
