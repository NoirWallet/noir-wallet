import { mergeActivityHistoryItems, type ActivityItem, type ActivityScope } from '@/core/activity'
import { asPrivateNearHistoryItem, selectNearHistoryItems } from '@/core/chains/near/history'
import { isNearImplicitAccountId } from '@/core/chains/near/identifiers'
import type { NearActivityHistorySource } from '@/infrastructure/chains/near'
import { logger } from '@/lib/logger'
import { ACTIVITY_HISTORY_CACHE_ITEM_LIMIT } from '../../activity/activity-history-cache'

interface NearHistoryDependencies {
  readonly chainId: string
  readonly source?: NearActivityHistorySource
  readonly readMainAddress: (scope: ActivityScope, chainId: string) => Promise<string | null>
  readonly readPrivateAddress?: (scope: ActivityScope, chainId: string) => Promise<string | null>
  readonly onHistoryRead?: (scope: ActivityScope, chainId: string, mode: 'main' | 'private') => void
}

export function createWalletNearHistoryReader({
  chainId,
  source,
  readMainAddress,
  readPrivateAddress,
  onHistoryRead
}: NearHistoryDependencies) {
  return async (scope: ActivityScope, cachedItems: readonly ActivityItem[]) => {
    if (!source) return []
    const address = await readMainAddress(scope, chainId)
    if (!address) return []
    const command = { ...scope, chainId }
    const cached = selectNearHistoryItems(cachedItems, command)
    const privateAddress = await readPrivateAddress?.(scope, chainId).catch(() => null)
    let mainItems: readonly ActivityItem[]
    try {
      mainItems = await source.readAddressActivity({ scope, address })
      onHistoryRead?.(scope, chainId, 'main')
    } catch {
      logger.warn('NEAR activity refresh failed', scope.keyDomainId, scope.accountId)
      return cached
    }
    let privateItems: readonly ActivityItem[] = []
    if (isNearImplicitAccountId(privateAddress) && privateAddress !== address) {
      try {
        const items = await source.readAddressActivity({ scope, address: privateAddress })
        privateItems = items.map(asPrivateNearHistoryItem)
        onHistoryRead?.(scope, chainId, 'private')
      } catch {
        logger.warn('NEAR private activity refresh failed', scope.keyDomainId, scope.accountId)
      }
    }
    return mergeActivityHistoryItems(
      cached,
      selectNearHistoryItems([...mainItems, ...privateItems], command),
      ACTIVITY_HISTORY_CACHE_ITEM_LIMIT
    )
  }
}
