import type { HistoryItem } from './api/endpoints'

const FAILED_STATUSES = new Set(['REJECTED', 'RELEASED', 'FAILED'])

export function isGasRequestTerminal(status: string): boolean {
  return status === 'SETTLED' || FAILED_STATUSES.has(status)
}

export function isGasStationMergeTerminal(status: string): boolean {
  return status === 'DONE' || status === 'REJECTED'
}

export function isGasStationHistoryFailed(item: Pick<HistoryItem, 'type' | 'status'>): boolean {
  if (item.type === 'deposit') return item.status === 'FAILED'
  if (item.type === 'merge_in' || item.type === 'merge_out') return item.status === 'REJECTED'
  return FAILED_STATUSES.has(item.status)
}

export function isGasStationHistoryPending(item: Pick<HistoryItem, 'type' | 'status'>): boolean {
  if (item.type === 'deposit') return item.status === 'REPORTED'
  if (item.type === 'merge_in' || item.type === 'merge_out')
    return !isGasStationMergeTerminal(item.status)
  // Unknown statuses stay in progress, matching the history API contract.
  return !isGasRequestTerminal(item.status)
}
