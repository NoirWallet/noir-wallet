import type { ActivityItem, ActivityScope } from '@/core/activity'

export interface NearHistoryCommand extends ActivityScope {
  readonly chainId: string
}

export function selectNearHistoryItems(
  items: readonly ActivityItem[],
  command: NearHistoryCommand
): readonly ActivityItem[] {
  return items.filter(
    item =>
      item.scope.keyDomainId === command.keyDomainId &&
      item.scope.accountId === command.accountId &&
      item.segments.some(
        segment => segment.target.kind === 'onchain' && segment.target.chainId === command.chainId
      )
  )
}

export function asPrivateNearHistoryItem(item: ActivityItem): ActivityItem {
  return Object.freeze({
    ...item,
    id: item.id.startsWith('rpc:near:')
      ? `rpc:near:private:${item.id.slice('rpc:near:'.length)}`
      : `${item.id}:private`,
    accountMode: 'private'
  })
}
