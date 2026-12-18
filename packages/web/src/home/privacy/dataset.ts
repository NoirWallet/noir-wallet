/**
 * Joins the registry with the market figures: each entry's private value, its changes, its share
 * and its exposed value, the chart's classes, and the list's filters. The rules follow the
 * dashboard's methodology: unknown figures are never counted as $0, an entry counted inside another
 * one is shown but not added again, and only the BN254 and BLS12-381 classes count as exposed.
 */
import { CURVE_LABELS } from './labels'
import { ZCASH_COIN } from './market'
import {
  CATEGORIES,
  CURVES,
  MITIGATIONS,
  RISK_CLASSES,
  TECHS,
  type Category,
  type Curve,
  type Entry,
  type MarketDocument,
  type Mitigation,
  type RiskClass,
  type Tech
} from './types'

/** Figures older than this are marked as stale */
export const STALE_AFTER_MS = 2 * 60 * 60 * 1000

export interface FigureSource {
  readonly label: string
  readonly url: string
  readonly fetchedAt: string
  readonly height?: number
}

export interface Row {
  readonly entry: Entry
  /** Private value in USD; null when no verifiable figure exists */
  readonly value: number | null
  /** Percent */
  readonly change1d: number | null
  readonly change7d: number | null
  /** Share of the total private value, from 0 to 1; null when the row is not counted */
  readonly share: number | null
  /** The value in the BN254 or BLS12-381 class */
  readonly exposed: number | null
  /** Added to the totals: it has a figure and no other entry already includes it */
  readonly counted: boolean
  /** USD withdrawn, less deposits, since the EF advisory; null where it is not tracked */
  readonly netWithdrawn: number | null
  readonly source: FigureSource | null
}

export interface Segment {
  readonly risk: RiskClass
  readonly value: number
  /** Entries in the class, with or without a figure */
  readonly count: number
  /** Entries in the class with a figure */
  readonly valued: number
}

export interface Dataset {
  /** Largest value first; entries without a figure last, by name */
  readonly rows: readonly Row[]
  readonly total: number
  /** In the chart's order */
  readonly segments: readonly Segment[]
  readonly tracked: number
  readonly valued: number
  /** The oldest read among the sources in use, ISO 8601; null with no figures at all */
  readonly updatedAt: string | null
  readonly stale: boolean
}

/** A pool's change in USD value, in percent, from its balance change and the price change */
export function poolChange(
  balance: number,
  balanceChange: number | null,
  priceChange: number | null
): number | null {
  if (balanceChange === null || priceChange === null) return null
  const before = (balance - balanceChange) / (1 + priceChange / 100)
  return before > 0 ? (balance / before - 1) * 100 : null
}

interface Figure {
  readonly value: number
  readonly change1d: number | null
  readonly change7d: number | null
  readonly source: FigureSource
}

function figureOf(entry: Entry, market: MarketDocument | null): Figure | null {
  const { valuation } = entry
  if (market === null) return null
  switch (valuation.method) {
    case 'defillama': {
      const data = market.defillama
      const protocol = data?.protocols[valuation.slug]
      if (!data || !protocol) return null
      return {
        value: protocol.tvl,
        change1d: protocol.change1d,
        change7d: protocol.change7d,
        source: {
          label: 'DefiLlama',
          url: `https://defillama.com/protocol/${encodeURIComponent(valuation.slug)}`,
          fetchedAt: data.fetchedAt
        }
      }
    }
    case 'coingecko-mcap': {
      const data = market.coingecko
      const coin = data?.coins[valuation.id]
      if (!data || !coin || coin.marketCap === null) return null
      return {
        value: coin.marketCap,
        change1d: coin.change24h,
        change7d: coin.change7d,
        source: {
          label: 'CoinGecko',
          url: `https://www.coingecko.com/en/coins/${encodeURIComponent(valuation.id)}`,
          fetchedAt: data.fetchedAt
        }
      }
    }
    case 'zecstats': {
      const data = market.zecstats
      if (!data) return null
      const pool = data.pools[valuation.pool]
      const weeklyPrice = market.coingecko?.coins[ZCASH_COIN]?.change7d ?? null
      return {
        value: pool.zec * data.priceUsd,
        change1d: poolChange(pool.zec, pool.change1d, data.priceChange24h),
        change7d: poolChange(pool.zec, pool.change7d, weeklyPrice),
        source: {
          label: 'ZecStats',
          url: 'https://zecstats.org/shielded',
          fetchedAt: data.fetchedAt,
          height: data.height
        }
      }
    }
    case 'none':
      return null
  }
}

function netWithdrawnOf(entry: Entry, market: MarketDocument | null): number | null {
  const { valuation } = entry
  if (valuation.method !== 'defillama') return null
  return market?.flows?.protocols[valuation.slug]?.netWithdrawn ?? null
}

function byValue(left: Row, right: Row): number {
  if (left.value !== right.value) {
    if (left.value === null) return 1
    if (right.value === null) return -1
    return right.value - left.value
  }
  return left.entry.name.localeCompare(right.entry.name)
}

function isExposedClass(risk: RiskClass): boolean {
  return risk === 'bn254' || risk === 'bls12-381'
}

export function buildDataset(
  entries: readonly Entry[],
  market: MarketDocument | null,
  now: number
): Dataset {
  const figures = entries.map(entry => ({ entry, figure: figureOf(entry, market) }))
  const isCounted = (entry: Entry, figure: Figure | null): figure is Figure =>
    figure !== null && entry.duplicateOf === undefined
  const total = figures.reduce(
    (sum, { entry, figure }) => (isCounted(entry, figure) ? sum + figure.value : sum),
    0
  )
  const rows = figures
    .map(({ entry, figure }): Row => {
      const counted = isCounted(entry, figure)
      return {
        entry,
        value: figure?.value ?? null,
        change1d: figure?.change1d ?? null,
        change7d: figure?.change7d ?? null,
        share: counted && total > 0 ? figure.value / total : null,
        exposed: counted && isExposedClass(entry.risk) ? figure.value : null,
        counted,
        netWithdrawn: netWithdrawnOf(entry, market),
        source: figure?.source ?? null
      }
    })
    .sort(byValue)
  const segments = RISK_CLASSES.map((risk): Segment => {
    const inClass = rows.filter(row => row.entry.risk === risk)
    return {
      risk,
      value: inClass.reduce((sum, row) => (row.counted ? sum + (row.value ?? 0) : sum), 0),
      count: inClass.length,
      valued: inClass.filter(row => row.value !== null).length
    }
  })
  const reads = [...new Set(rows.flatMap(row => (row.source ? [row.source.fetchedAt] : [])))]
  const updatedAt = reads.length
    ? reads.reduce((oldest, time) => (Date.parse(time) < Date.parse(oldest) ? time : oldest))
    : null
  return {
    rows,
    total,
    segments,
    tracked: rows.length,
    valued: rows.filter(row => row.value !== null).length,
    updatedAt,
    stale: updatedAt === null || now - Date.parse(updatedAt) > STALE_AFTER_MS
  }
}

export function segmentOf(dataset: Dataset, risk: RiskClass): Segment {
  return (
    dataset.segments.find(segment => segment.risk === risk) ?? {
      risk,
      value: 0,
      count: 0,
      valued: 0
    }
  )
}

/** An exposed entry's mitigation; an entry nobody has filled in counts as no response */
export function mitigationOf(entry: Entry): Mitigation {
  return entry.mitigation ?? 'no-response'
}

export interface FixProgress {
  /** The entries in the BN254 class, largest value first */
  readonly rows: readonly Row[]
  /** How many of them are at each status, in the fix-progress order */
  readonly counts: readonly { readonly status: Mitigation; readonly count: number }[]
  /** What they hold, counted once */
  readonly value: number
  /** How many no longer rely on BN254 */
  readonly resolved: number
}

/** Where the BN254 entries stand, for the fix-progress section */
export function fixProgress(dataset: Dataset): FixProgress {
  const rows = dataset.rows.filter(row => row.entry.risk === 'bn254')
  return {
    rows,
    counts: MITIGATIONS.map(status => ({
      status,
      count: rows.filter(row => mitigationOf(row.entry) === status).length
    })),
    value: rows.reduce((sum, row) => sum + (row.counted ? (row.value ?? 0) : 0), 0),
    resolved: rows.filter(row => mitigationOf(row.entry) === 'resolved').length
  }
}

export interface Filters {
  readonly risk: RiskClass | 'all'
  readonly category: Category | 'all'
  /** A chain as the registry spells it; '' for every chain */
  readonly chain: string
  readonly curve: Curve | 'all'
  readonly tech: Tech | 'all'
  readonly query: string
}

export const NO_FILTERS: Filters = {
  risk: 'all',
  category: 'all',
  chain: '',
  curve: 'all',
  tech: 'all',
  query: ''
}

export function isFiltered(filters: Filters): boolean {
  return (
    filters.risk !== 'all' ||
    filters.category !== 'all' ||
    filters.chain !== '' ||
    filters.curve !== 'all' ||
    filters.tech !== 'all' ||
    filters.query.trim() !== ''
  )
}

/** Name, symbol, pool, proof system and curves, for the search box */
function searchText(entry: Entry): string {
  return [
    entry.name,
    entry.symbol ?? '',
    entry.pool ?? '',
    entry.proofSystem ?? '',
    ...entry.curves,
    ...entry.curves.map(curve => CURVE_LABELS[curve])
  ]
    .join(' ')
    .toLowerCase()
}

export function matches(row: Row, filters: Filters): boolean {
  const { entry } = row
  if (filters.risk !== 'all' && entry.risk !== filters.risk) return false
  if (filters.category !== 'all' && entry.category !== filters.category) return false
  if (filters.chain !== '' && !entry.chains.includes(filters.chain)) return false
  if (filters.curve !== 'all' && !entry.curves.includes(filters.curve)) return false
  if (filters.tech !== 'all' && !entry.tech.includes(filters.tech)) return false
  const words = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length > 0) {
    const text = searchText(entry)
    if (!words.every(word => text.includes(word))) return false
  }
  return true
}

export interface Summary {
  readonly count: number
  readonly value: number
  readonly exposed: number
}

export function summarize(rows: readonly Row[]): Summary {
  return rows.reduce(
    (summary, row) => ({
      count: summary.count + 1,
      value: summary.value + (row.counted ? (row.value ?? 0) : 0),
      exposed: summary.exposed + (row.exposed ?? 0)
    }),
    { count: 0, value: 0, exposed: 0 }
  )
}

/** Every chain in the rows, the ones holding the most value first */
export function chainsOf(rows: readonly Row[]): string[] {
  const value = new Map<string, number>()
  for (const row of rows) {
    for (const chain of row.entry.chains) {
      value.set(chain, (value.get(chain) ?? 0) + (row.counted ? (row.value ?? 0) : 0))
    }
  }
  return [...value.keys()].sort(
    (left, right) => (value.get(right) ?? 0) - (value.get(left) ?? 0) || left.localeCompare(right)
  )
}

/** The page's two tabs: the BN254 monitor and post-quantum readiness */
export type View = 'bn254' | 'pq'

/**
 * The tab a page address opens: ?view=pq or #post-quantum opens post-quantum readiness, anything
 * else the BN254 monitor
 */
export function viewFromAddress(search: string, hash: string): View {
  return new URLSearchParams(search).get('view') === 'pq' || hash === '#post-quantum'
    ? 'pq'
    : 'bn254'
}

/** The address query for a tab and the list's filters; the BN254 tab is the default and adds nothing */
export function addressQuery(view: View, filters: Filters): string {
  const query = new URLSearchParams(filtersToQuery(filters))
  if (view === 'pq') query.set('view', 'pq')
  const text = query.toString()
  return text ? `?${text}` : ''
}

/** The value if it is one of the allowed ones, otherwise 'all' */
export function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | 'all' {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : 'all'
}

/** The filters in a page address's query (?risk=bn254&chain=Ethereum…); unknown values are dropped */
export function filtersFromQuery(search: string): Filters {
  const query = new URLSearchParams(search)
  return {
    risk: oneOf(query.get('risk'), RISK_CLASSES),
    category: oneOf(query.get('category'), CATEGORIES),
    chain: query.get('chain') ?? '',
    curve: oneOf(query.get('curve'), CURVES),
    tech: oneOf(query.get('tech'), TECHS),
    query: query.get('q') ?? ''
  }
}

/** The query that reproduces the filters, '' when nothing is filtered */
export function filtersToQuery(filters: Filters): string {
  const query = new URLSearchParams()
  if (filters.risk !== 'all') query.set('risk', filters.risk)
  if (filters.category !== 'all') query.set('category', filters.category)
  if (filters.chain !== '') query.set('chain', filters.chain)
  if (filters.curve !== 'all') query.set('curve', filters.curve)
  if (filters.tech !== 'all') query.set('tech', filters.tech)
  if (filters.query.trim() !== '') query.set('q', filters.query.trim())
  const text = query.toString()
  return text ? `?${text}` : ''
}
