import type { ActivityItem, ActivityScope } from '@/core/activity'
import type {
  HistoryMode,
  HistoryReader,
  HistoryRegistration,
  HistorySnapshot
} from '@/infrastructure/activity/history-reader'

const ACTIVITY_REFRESH_TTL_MS = 5 * 60_000
const PENDING_ACTIVITY_REFRESH_TTL_MS = 30_000

export function activityItemIncludesChain(item: ActivityItem, chainId: string): boolean {
  return item.segments.some(
    segment => segment.target.kind === 'onchain' && segment.target.chainId === chainId
  )
}

export function itemsForChains(items: readonly ActivityItem[], chainIds: ReadonlySet<string>) {
  return items.filter(item =>
    item.segments.some(
      segment => segment.target.kind === 'onchain' && chainIds.has(segment.target.chainId)
    )
  )
}

export async function readHistorySources(
  registrations: readonly HistoryRegistration[],
  scope: ActivityScope,
  mode: HistoryMode,
  shared: {
    readonly items: readonly ActivityItem[]
    readonly refreshedAtByChainId: Readonly<Record<string, number>>
  } | null
) {
  const groups = new Map<HistoryReader, Set<string>>()
  for (const { chain, reader } of registrations) {
    const ids = groups.get(reader) ?? new Set<string>()
    ids.add(chain.id)
    groups.set(reader, ids)
  }
  return Promise.all(
    [...groups].map(async ([reader, chainIds]) => {
      const cache: HistorySnapshot | undefined = await reader
        .readCache?.(scope, mode, chainIds)
        .catch(() => undefined)
      const items = itemsForChains(
        reader.readCache ? (cache?.items ?? []) : (shared?.items ?? []),
        chainIds
      )
      return {
        reader,
        chainIds,
        items,
        hasMore: cache?.hasMoreByChainId,
        stale: (chainId: string, now: number, pageCount: number) => {
          if (pageCount > 1) return cache?.hasMoreByChainId.has(chainId) ?? false
          if (reader.readCache) return (cache?.retryAfterByChainId[chainId] ?? 0) <= now
          const refreshedAt = shared?.refreshedAtByChainId[chainId]
          const pending = items.some(
            item =>
              item.status !== 'final' &&
              item.status !== 'failed' &&
              activityItemIncludesChain(item, chainId)
          )
          const ttl = pending ? PENDING_ACTIVITY_REFRESH_TTL_MS : ACTIVITY_REFRESH_TTL_MS
          return refreshedAt === undefined || refreshedAt > now || now - refreshedAt >= ttl
        },
        refresh: (selected: ReadonlySet<string>, pageCount: number, partition: string) =>
          reader.refresh({
            scope,
            mode,
            chainIds: selected,
            fallback: items,
            pageCount,
            partition,
            hasMoreKeys: cache?.hasMoreKeys ?? new Set()
          })
      }
    })
  )
}
