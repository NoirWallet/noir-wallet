import { mergeActivityHistoryItems, type ActivityItem, type ActivityScope } from '@/core/activity'
import type { HistoryProvider, HistoryReader } from '@/core/chains/contracts/history'
import type { configureNearHistory } from '@/infrastructure/activity/configured-history-sources'
import { formatLogError, logger } from '@/lib/logger'
import { ACTIVITY_HISTORY_CACHE_ITEM_LIMIT } from '../../activity/activity-history-cache'
import { resolveChainAddress, type HistoryReaderContext } from '../../activity/history-bindings'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'

function isNearRpcHistoryItem(item: ActivityItem): boolean {
  return (
    item.source === 'rpc' &&
    item.segments.some(
      segment => segment.target.kind === 'onchain' && segment.target.chainId.startsWith('near:')
    )
  )
}

function nearRpcTransactionHashes(item: ActivityItem): readonly string[] {
  return item.segments.flatMap(segment => {
    const hash = segment.evidence?.transactionHash
    return segment.target.kind === 'onchain' && segment.target.chainId.startsWith('near:') && hash
      ? [hash]
      : []
  })
}

function isNearKeyRpcHistoryItem(item: ActivityItem): boolean {
  return item.id.startsWith('rpc:near:key:') || item.id.startsWith('rpc:near:private:key:')
}

export function retainedAfterNearRpcRefresh(
  items: readonly ActivityItem[],
  refreshedMode: 'main' | 'private',
  freshItems: readonly ActivityItem[],
  options: { readonly keyActionsFailed?: boolean } = {}
): readonly ActivityItem[] {
  const freshHashes = new Set(freshItems.flatMap(nearRpcTransactionHashes))
  return items.filter(item => {
    if (!isNearRpcHistoryItem(item)) return true
    const isPrivate = item.accountMode === 'private'
    const inRefreshedMode = refreshedMode === 'private' ? isPrivate : !isPrivate
    if (!inRefreshedMode) return true
    if (options.keyActionsFailed && isNearKeyRpcHistoryItem(item)) return true
    if (freshItems.length === 0) return false
    return !nearRpcTransactionHashes(item).some(hash => freshHashes.has(hash))
  })
}

function withNearPrivateAccountMode(items: readonly ActivityItem[]): readonly ActivityItem[] {
  return Object.freeze(
    items.map(item =>
      Object.freeze({
        ...item,
        id: item.id.startsWith('rpc:near:')
          ? `rpc:near:private:${item.id.slice('rpc:near:'.length)}`
          : `${item.id}:private`,
        accountMode: 'private' as const
      })
    )
  )
}

interface NearHistoryOptions extends HistoryReaderContext {
  readonly readNearPrivateExecutionAddress?: (
    scope: ActivityScope,
    chainId: string
  ) => Promise<string | null>
}

export function createNearActivityReader(
  { nearNetwork, nearHistory }: ReturnType<typeof configureNearHistory>,
  { storageRepository, onHistoryRead, readNearPrivateExecutionAddress }: NearHistoryOptions
) {
  const requestPrivateAddress = readNearPrivateExecutionAddress
    ? (scope: ActivityScope) =>
        readNearPrivateExecutionAddress(scope, nearNetwork.chainId).then(value =>
          value && /^[0-9a-f]{64}$/.test(value) ? value : null
        )
    : undefined

  const refresh: HistoryReader['refresh'] = async ({ scope, fallback: fallbackItems }) => {
    if (!nearHistory || DEFAULT_NETWORK !== 'mainnet') return Object.freeze([])
    const address = await resolveChainAddress(storageRepository, scope, 'near', nearNetwork.chainId)
    if (!address) return Object.freeze([])
    const privateAddress = await requestPrivateAddress?.(scope).catch(() => null)
    try {
      const mainRead = await nearHistory.readAddressActivity({ scope, address })
      const mainItems = mainRead.items
      onHistoryRead?.(scope, nearNetwork.chainId, 'main')
      let retained = retainedAfterNearRpcRefresh(fallbackItems, 'main', mainItems, {
        keyActionsFailed: mainRead.keyActionsFailed
      })
      let privateItems: readonly ActivityItem[] = []
      if (privateAddress && privateAddress !== address) {
        try {
          const privateRead = await nearHistory.readAddressActivity({
            scope,
            address: privateAddress
          })
          privateItems = withNearPrivateAccountMode(privateRead.items)
          onHistoryRead?.(scope, nearNetwork.chainId, 'private')
          retained = retainedAfterNearRpcRefresh(retained, 'private', privateItems, {
            keyActionsFailed: privateRead.keyActionsFailed
          })
        } catch (error) {
          logger.warn(
            `NEAR private activity refresh failed: ${error instanceof Error ? error.name : 'UnknownError'}`,
            scope.keyDomainId,
            scope.accountId
          )
          privateItems = fallbackItems.filter(item => item.accountMode === 'private')
        }
      }
      return mergeActivityHistoryItems(
        retained,
        [...mainItems, ...privateItems],
        ACTIVITY_HISTORY_CACHE_ITEM_LIMIT
      )
    } catch (error) {
      logger.warn(
        `NEAR activity refresh failed: ${formatLogError(error)}`,
        scope.keyDomainId,
        scope.accountId
      )
      return fallbackItems
    }
  }

  const reader: HistoryReader = { refresh }
  const createReader: HistoryProvider['createReader'] = chain =>
    nearHistory && chain.id === nearNetwork.chainId ? reader : undefined

  const readPrivateAddress = requestPrivateAddress
    ? (scope: ActivityScope) =>
        requestPrivateAddress(scope).catch(error => {
          logger.warn(
            `Activity NEAR private address lookup failed: ${formatLogError(error)}`,
            scope.keyDomainId,
            scope.accountId
          )
          return null
        })
    : undefined

  return { createReader, readPrivateAddress }
}
