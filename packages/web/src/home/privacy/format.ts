/** How the dashboard writes money, shares, changes and times (US English, UTC) */

const MINUS = '−'

/** A chain's size, to three figures: '$933B', '$11.3B', '$999M' */
export function formatSize(value: number): string {
  const [scale, unit] = value >= 1e12 ? [1e12, 'T'] : value >= 1e9 ? [1e9, 'B'] : [1e6, 'M']
  const figure = value / scale
  return `$${figure >= 100 ? Math.round(figure) : figure.toFixed(1)}${unit}`
}

export function formatUsd(value: number | null): string {
  if (value === null) return 'N/A'
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`
  return value > 0 ? '<$1K' : '$0'
}

export interface NetFlow {
  readonly text: string
  /** Out: more withdrawn than deposited; in: the reverse; null below $1K or without a figure */
  readonly direction: 'out' | 'in' | null
}

/** Net withdrawals in USD as a direction and an unsigned amount: "$40.0M out", "$35.8K in" */
export function formatNetFlow(netWithdrawn: number | null): NetFlow {
  if (netWithdrawn === null) return { text: 'N/A', direction: null }
  if (Math.abs(netWithdrawn) < 1e3) return { text: '$0', direction: null }
  return netWithdrawn > 0
    ? { text: `${formatUsd(netWithdrawn)} out`, direction: 'out' }
    : { text: `${formatUsd(-netWithdrawn)} in`, direction: 'in' }
}

/** A share of the total, from 0 to 1 */
export function formatShare(share: number | null): string {
  if (share === null) return '—'
  if (share >= 0.01) return `${(share * 100).toFixed(1)}%`
  if (share >= 0.001) return `${(share * 100).toFixed(2)}%`
  return share > 0 ? '<0.1%' : '0%'
}

/** A change in percent, signed */
export function formatChange(change: number | null): string {
  if (change === null) return 'N/A'
  const rounded = Math.abs(change) < 0.05 ? 0 : change
  return `${rounded > 0 ? '+' : rounded < 0 ? MINUS : ''}${Math.abs(rounded).toFixed(1)}%`
}

const DAY = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC'
})
const DAY_FIRST = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC'
})
const TIME = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC'
})

/** 'Dec 7, 2026' from an ISO time or a YYYY-MM-DD day */
export function formatDay(value: string): string {
  const time = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value)
  return Number.isNaN(time) ? value : DAY.format(time)
}

/** '7 Dec 2026', for the quantum tracker */
export function formatDayFirst(value: string): string {
  const time = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value)
  return Number.isNaN(time) ? value : DAY_FIRST.format(time)
}

/** 'Dec 7, 2026, 09:20 UTC' */
export function formatMoment(value: string): string {
  const time = Date.parse(value)
  return Number.isNaN(time) ? value : `${DAY.format(time)}, ${TIME.format(time)} UTC`
}

/** '4 min ago', '3 h ago', '2 days ago' */
export function formatAgo(value: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(value)) / 60_000))
  if (Number.isNaN(minutes)) return value
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.round(hours / 24)} days ago`
}
