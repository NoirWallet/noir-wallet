import { mergeActivityHistoryItems, type ActivityItem } from '@/core/activity'
import type { HistoryProvider, HistoryReader } from '@/core/chains/contracts/history'
import type { configureSolanaHistory } from '@/infrastructure/activity/configured-history-sources'
import { formatLogError, logger } from '@/lib/logger'
import { ACTIVITY_HISTORY_CACHE_ITEM_LIMIT } from '../../activity/activity-history-cache'
import { resolveChainAddress, type HistoryReaderContext } from '../../activity/history-bindings'

function solanaSignature(item: ActivityItem): string | null {
  const prefix = 'rpc:solana:'
  return item.id.startsWith(prefix) ? item.id.slice(prefix.length) : null
}

export function createSolanaActivityReader(
  { solanaNetwork, solanaHistory }: ReturnType<typeof configureSolanaHistory>,
  { storageRepository, onHistoryRead }: HistoryReaderContext
): HistoryProvider {
  const refresh: HistoryReader['refresh'] = async ({ scope, fallback: fallbackItems }) => {
    if (!solanaHistory) return Object.freeze([])
    const address = await resolveChainAddress(
      storageRepository,
      scope,
      'solana',
      solanaNetwork.chainId
    )
    if (!address) return Object.freeze([])
    try {
      const finalizedSignatures = fallbackItems.flatMap(item => {
        if (item.status !== 'final' && item.status !== 'failed') return []
        const signature = solanaSignature(item)
        return signature ? [signature] : []
      })
      const untilSignature = finalizedSignatures[0]
      const fresh = await solanaHistory.readAddressActivity({
        scope,
        address,
        knownFinalizedSignatures: finalizedSignatures,
        ...(untilSignature === undefined ? {} : { untilSignature })
      })
      onHistoryRead?.(scope, solanaNetwork.chainId)
      return mergeActivityHistoryItems(fallbackItems, fresh, ACTIVITY_HISTORY_CACHE_ITEM_LIMIT)
    } catch (error) {
      logger.warn(
        `Solana activity refresh failed: ${formatLogError(error)}`,
        scope.keyDomainId,
        scope.accountId
      )
      return fallbackItems
    }
  }

  const reader: HistoryReader = { refresh }
  return {
    createReader: chain =>
      solanaHistory && chain.id === solanaNetwork.chainId ? reader : undefined
  }
}
