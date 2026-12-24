import type { HistoryItem } from './api/endpoints'

const FAILED_STATUSES = new Set(['REJECTED', 'RELEASED', 'FAILED'])
const TERMINAL_STATUSES = new Set(['SETTLED', 'REJECTED', 'RELEASED', 'FAILED'])

export function isGasStationHistoryFailed(item: Pick<HistoryItem, 'type' | 'status'>): boolean {
  if (item.type === 'deposit') return item.status === 'FAILED'
  return FAILED_STATUSES.has(item.status)
}

export function isGasStationHistoryPending(item: Pick<HistoryItem, 'type' | 'status'>): boolean {
  if (item.type === 'deposit') return item.status === 'REPORTED'
  // Unknown statuses stay in progress, matching the history API contract.
  return !TERMINAL_STATUSES.has(item.status)
}
