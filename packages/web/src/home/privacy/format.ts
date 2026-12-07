/** How the dashboard writes money, shares, changes and times (US English, UTC) */

const MINUS = '−'

export function formatUsd(value: number | null): string {
  if (value === null) return 'N/A'
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`
  return value > 0 ? '<$1K' : '$0'
}

/** Net withdrawals in USD: below zero (more deposited than withdrawn) carries a minus sign */
export function formatNetWithdrawn(value: number | null): string {
  if (value === null || value >= 0) return formatUsd(value)
  return value <= -1e3 ? `${MINUS}${formatUsd(-value)}` : '$0'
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
