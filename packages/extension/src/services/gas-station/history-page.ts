import type { HistoryItem, HistoryPage } from './api/endpoints'

export function historyItemId(item: HistoryItem): string {
  return String(item.id)
}

export function mergeHistoryPage(previous: HistoryPage, next: HistoryPage): HistoryPage {
  const seen = new Set(previous.list.map(historyItemId))
  const appended = next.list.filter(item => !seen.has(historyItemId(item)))
  return { ...next, list: [...previous.list, ...appended] }
}

/**
 * Apply a newest-first poll snapshot onto an already loaded list.
 * New leading items are prepended; matching ids are replaced in place;
 * later pages already loaded by the user stay in the list.
 */
export function applyHistoryPoll(previous: HistoryPage, latestItems: HistoryItem[]): HistoryPage {
  const latestById = new Map(latestItems.map(item => [historyItemId(item), item]))
  const previousIds = new Set(previous.list.map(historyItemId))
  const added: HistoryItem[] = []
  for (const item of latestItems) {
    if (previousIds.has(historyItemId(item))) break
    added.push(item)
  }
  const updated = previous.list.map(item => latestById.get(historyItemId(item)) ?? item)
  return { ...previous, list: [...added, ...updated] }
}
