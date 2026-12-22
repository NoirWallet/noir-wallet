/**
 * The quantum tracker's list of every chain, with a search and filters: its size, where its
 * signing stands, what happens to an address and the next milestone. A row opens the chain's panel.
 */
import type { RefObject } from 'react'
import { PqIcon } from './PqIcons'
import { Identity } from './PqMarks'
import { formatDayFirst, formatSize } from './privacy/format'
import {
  MARKET_GROUPS,
  PQ_MARKET,
  isNoirChain,
  listStep,
  stepDate,
  type MarketChain
} from './privacy/pq-market'
import { PQ_CHAINS } from './privacy/pq-notes'
import { ADDRESS_LABELS, STATUS_LABELS, chainGroup, type PqStatus } from './privacy/pq-status'
import { PQ_VALUES, PQ_VALUES_ON } from './privacy/pq-values'

const EXTERNAL = { target: '_blank', rel: 'noopener noreferrer' } as const
const COLUMNS = ['Chain', 'Size', 'PQ signing', 'Your address', 'Next milestone']

export type ListFilter = PqStatus | 'all' | 'noir'

function Row({
  chain,
  now,
  onOpen
}: {
  chain: MarketChain
  now: number
  onOpen: (id: string) => void
}) {
  const step = listStep(chain, now)
  return (
    <li>
      <button
        type="button"
        className={`pq-data is-${chain.status}`}
        onClick={() => onOpen(chain.id)}
      >
        <span className="pq-data-name">
          <Identity chain={chain} />
          {isNoirChain(chain) ? (
            <small>{chainGroup(chain.id) === 'soon' ? 'Planned for Noir' : 'In Noir'}</small>
          ) : null}
        </span>
        <span className="pq-data-size">
          <span className="sr">Size </span>
          {formatSize(PQ_VALUES[chain.id] ?? 0)}
        </span>
        <span className="pq-stage">{STATUS_LABELS[chain.status]}</span>
        <span className="pq-data-addr">
          <span className="sr">Your address: </span>
          {ADDRESS_LABELS[chain.address]}
        </span>
        <span className="pq-data-step">
          <span className="sr">Next milestone: </span>
          {step ? step.title : 'None announced'}
          {step ? <small>{stepDate(step.when)}</small> : null}
        </span>
      </button>
    </li>
  )
}

export function PqList({
  filter,
  query,
  now,
  inputRef,
  onFilter,
  onQuery,
  onOpen
}: {
  filter: ListFilter
  query: string
  now: number
  inputRef: RefObject<HTMLInputElement | null>
  onFilter: (filter: ListFilter) => void
  onQuery: (query: string) => void
  onOpen: (id: string) => void
}) {
  const wanted = query.trim().toLowerCase()
  const filters: readonly (readonly [ListFilter, string])[] = [
    ['all', `All ${PQ_MARKET.length}`],
    ['noir', `Noir · ${PQ_CHAINS.length}`],
    ...MARKET_GROUPS.map(
      ({ status, chains }) => [status, `${STATUS_LABELS[status]} · ${chains.length}`] as const
    )
  ]
  const rows = PQ_MARKET.filter(
    chain =>
      (filter === 'all' || (filter === 'noir' ? isNoirChain(chain) : chain.status === filter)) &&
      `${chain.name} ${chain.symbol}`.toLowerCase().includes(wanted)
  )
  return (
    <>
      <label className="pq-search">
        <PqIcon name="search" size={20} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          autoComplete="off"
          placeholder="Search by name or symbol"
          aria-label="Search chains"
          onChange={event => onQuery(event.target.value)}
        />
        <span role="status">
          {rows.length} {rows.length === 1 ? 'chain' : 'chains'}
        </span>
      </label>
      <div className="pq-filters pq-list-filters" role="group" aria-label="Filter the list">
        {filters.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="pq-filter"
            aria-pressed={filter === key}
            onClick={() => onFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="pq-tablehead" aria-hidden="true">
        {COLUMNS.map(column => (
          <span key={column}>{column}</span>
        ))}
      </div>
      {rows.length > 0 ? (
        <ul>
          {rows.map(chain => (
            <Row key={chain.id} chain={chain} now={now} onOpen={onOpen} />
          ))}
        </ul>
      ) : (
        <p className="pq-empty">No matches. Try a different name, symbol or filter.</p>
      )}
      <p className="pq-caption">
        Size on {formatDayFirst(PQ_VALUES_ON)} shows token market cap from{' '}
        <a href="https://www.coingecko.com" {...EXTERNAL}>
          CoinGecko
        </a>{' '}
        or, for chains without a native token, total value locked from{' '}
        <a href="https://defillama.com" {...EXTERNAL}>
          DefiLlama
        </a>
        . “Your address” shows whether you can keep it when you switch to PQ signing.
      </p>
    </>
  )
}
