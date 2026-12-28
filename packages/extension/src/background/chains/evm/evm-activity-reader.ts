import {
  inferPrivateExecutionAddressFromLocalGraphs,
  mergeActivityHistoryItems,
  type ActivityItem,
  type ActivityScope
} from '@/core/activity'
import type {
  HistoryProvider,
  HistoryReader,
  HistorySnapshot
} from '@/core/chains/contracts/history'
import type { configureEvmHistory } from '@/infrastructure/activity/configured-history-sources'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import type { TransactionGraph } from '@/core/transactions/domain'
import {
  findEvmIdentityContext,
  privateIdentityKind,
  resolveIdentity
} from '@/infrastructure/chains/evm/evm-account-identity'
import { listEvmHistoryCacheByScope } from '@/infrastructure/chains/evm/evm-activity-history-cache'
import { BASE_ACROSS_CHAIN_ID } from '@/infrastructure/chains/evm/evm-base-across-receipts'
import {
  hasObservedEvmReceipt,
  removeSupersededEvmReceipts
} from '@/infrastructure/chains/evm/evm-indexed-activity'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import { activityItemIncludesChain } from '@/services/activity/supplemental-history'
import {
  incomingEvmTokenReceipts,
  type EvmTokenReceipt
} from '@/services/tokens/detected-evm-asset-coordinator'
import { accountIdentityReaders } from '../../account/account-networks'
import type {
  ActivityStorageRepository,
  HistoryReaderContext
} from '../../activity/history-bindings'
import { credentialSession } from '../../wallet/credential-session'

export async function resolveOptionalEvmPrivateHistoryAddress(input: {
  readonly includePrivate: boolean
  readonly privateAvailable: boolean
  readonly hasUnlockSession?: () => Promise<boolean>
  readonly deriveAddress: () => Promise<string | undefined>
}): Promise<string | null> {
  if (!input.includePrivate || !input.privateAvailable) return null
  try {
    if (input.hasUnlockSession && !(await input.hasUnlockSession())) return null
    return (await input.deriveAddress())?.toLowerCase() ?? null
  } catch {
    return null
  }
}

async function resolveEvmExecutionAddresses(
  storageRepository: ActivityStorageRepository,
  scope: ActivityScope,
  chainIds: ReadonlySet<string>,
  needsPrivate: (main: string) => boolean,
  cachedOnly = false
) {
  const snapshot = await readActiveStorageV2Snapshot(storageRepository)
  if (!snapshot) return null
  const context = findEvmIdentityContext(snapshot, scope, chainIds)
  if (!context) return null
  const primary = await resolveIdentity(context, 'main', accountIdentityReaders)
  if (!primary) return null
  const main = primary.identity.value.toLowerCase()
  const kind = privateIdentityKind(context.keyDomainSource)
  const privateAddress = await resolveOptionalEvmPrivateHistoryAddress({
    includePrivate: needsPrivate(main) && (!cachedOnly || kind === 'bound'),
    privateAvailable: kind !== 'unavailable',
    deriveAddress: async () =>
      (await resolveIdentity(context, 'private', accountIdentityReaders))?.identity.value
  })
  return Object.freeze({ main, privateAddress, canInferPrivate: kind === 'derived' })
}

function scopeEvmActivityMode(item: ActivityItem, accountMode: 'main' | 'private'): ActivityItem {
  if (
    accountMode === 'main' ||
    item.id.endsWith(':private') ||
    /:private:(native|token)$/.test(item.id)
  )
    return item
  const scopedId = item.id.replace(/:(native|token)$/, ':private:$1')
  return Object.freeze({
    ...item,
    id: scopedId === item.id ? `${item.id}:private` : scopedId,
    accountMode: 'private'
  })
}

function filterItemsForChain(
  items: readonly ActivityItem[],
  chainId: string
): readonly ActivityItem[] {
  return Object.freeze(items.filter(item => activityItemIncludesChain(item, chainId)))
}

interface EvmHistoryOptions extends HistoryReaderContext {
  readonly isHistoryActive: (scope: ActivityScope, chainId: string) => Promise<boolean>
  readonly onSwapReceiptObserved?: () => void
  readonly onTokenReceipts?: (
    scope: ActivityScope,
    main: string,
    receipts: readonly EvmTokenReceipt[]
  ) => Promise<void>
}

export function createEvmActivityReader(
  { evmHistory, baseAcrossHistory }: ReturnType<typeof configureEvmHistory>,
  {
    storageRepository,
    isHistoryActive,
    onHistoryRead,
    onSwapReceiptObserved,
    onTokenReceipts
  }: EvmHistoryOptions
) {
  const receiptRefreshes = new Map<string, Promise<void>>()
  function refreshSwapReceipt(
    scope: ActivityScope,
    chainId: string,
    recipient: string,
    hash: string
  ) {
    if (
      !evmHistory.chainIds.has(chainId) ||
      !/^0x[0-9a-f]{40}$/i.test(recipient) ||
      !/^0x[0-9a-f]{64}$/i.test(hash)
    ) {
      return Promise.resolve()
    }
    const address = recipient.toLowerCase()
    const receiptTransactionHash = hash.toLowerCase()
    const key = JSON.stringify([
      scope.keyDomainId,
      scope.accountId,
      chainId,
      address,
      receiptTransactionHash
    ])
    const pending = receiptRefreshes.get(key)
    if (pending) return pending

    const refresh = (async () => {
      for (const delay of [0, 5_000, 15_000, 30_000]) {
        if (delay) await waitForDelayOrAbort(delay)
        if (!(await isHistoryActive(scope, chainId))) return
        const owned = await resolveEvmExecutionAddresses(
          storageRepository,
          scope,
          new Set([chainId]),
          main => address !== main
        )
        if (!owned || (address !== owned.main && address !== owned.privateAddress)) return
        const { sources } = await evmHistory.resolve()
        const entry = sources.find(candidate => candidate.chainId === chainId)
        if (!entry) return
        const items = await entry.source
          .readAddressActivity({ scope, address, receiptTransactionHash })
          .catch(() => [])
        if (hasObservedEvmReceipt(items, receiptTransactionHash)) {
          onHistoryRead?.(scope, chainId, address === owned.main ? 'main' : 'private')
          onSwapReceiptObserved?.()
          return
        }
      }
    })().finally(() => receiptRefreshes.delete(key))
    receiptRefreshes.set(key, refresh)
    return refresh
  }

  const refresh: HistoryReader['refresh'] = async ({
    scope,
    mode: accountMode,
    chainIds,
    fallback: fallbackItems,
    pageCount: historyPageCount,
    hasMoreKeys
  }) => {
    const addresses = await resolveEvmExecutionAddresses(
      storageRepository,
      scope,
      chainIds,
      () => accountMode !== 'main'
    )
    if (!addresses) {
      if (historyPageCount > 1) throw new Error('EVM history address is unavailable')
      return Object.freeze(
        fallbackItems.filter(item =>
          [...chainIds].some(chainId => activityItemIncludesChain(item, chainId))
        )
      )
    }
    const selectedAddresses = [
      ...(accountMode !== 'private'
        ? [Object.freeze({ address: addresses.main, accountMode: 'main' as const })]
        : []),
      ...(accountMode !== 'main' && addresses.privateAddress
        ? [Object.freeze({ address: addresses.privateAddress, accountMode: 'private' as const })]
        : [])
    ]
    const { sources: evmHistorySources, batch: evmBatchHistory } = selectedAddresses.length
      ? await evmHistory.resolve()
      : { sources: [], batch: undefined }
    const batchEntries =
      historyPageCount > 1
        ? []
        : evmHistorySources.filter(entry => chainIds.has(entry.chainId) && entry.kind === 'proxy')
    const locked =
      batchEntries.length > 0 &&
      !addresses.privateAddress &&
      !(await credentialSession.hasUnlockSession())
    const baseAcrossResults =
      baseAcrossHistory && historyPageCount === 1 && chainIds.has(BASE_ACROSS_CHAIN_ID)
        ? Promise.allSettled(
            selectedAddresses.map(async selected => ({
              selected,
              items: await baseAcrossHistory({ scope, address: selected.address })
            }))
          )
        : []
    const batchResults = await Promise.allSettled(
      selectedAddresses.map(async selected => ({
        selected,
        results: await evmBatchHistory?.readAddressActivities(
          batchEntries.map(entry => ({
            chainId: entry.chainId,
            address: selected.address,
            scope
          })),
          { locked }
        )
      }))
    )
    const items: ActivityItem[] =
      historyPageCount > 1
        ? fallbackItems.filter(item =>
            [...chainIds].some(chainId => activityItemIncludesChain(item, chainId))
          )
        : []
    for (let index = 0; index < batchResults.length; index++) {
      const result = batchResults[index]
      const selected = selectedAddresses[index]
      for (const entry of batchEntries) {
        const fresh =
          result.status === 'fulfilled' ? result.value.results?.get(entry.chainId) : undefined
        if (fresh) {
          for (const item of fresh) {
            items.push(scopeEvmActivityMode(item, selected.accountMode))
          }
        } else {
          items.push(
            ...filterItemsForChain(fallbackItems, entry.chainId).filter(item =>
              selected.accountMode === 'private'
                ? item.accountMode === 'private'
                : item.accountMode !== 'private'
            )
          )
          console.warn(`[Activity] EVM ${entry.chainId} batch history failed`)
        }
      }
    }
    const targets = evmHistorySources.flatMap(entry =>
      chainIds.has(entry.chainId) && (historyPageCount > 1 || entry.kind !== 'proxy')
        ? selectedAddresses
            .filter(
              selected =>
                historyPageCount === 1 || hasMoreKeys.has(`${entry.chainId}:${selected.address}`)
            )
            .map(address => Object.freeze({ ...entry, ...address }))
        : []
    )
    if (historyPageCount > 1) {
      const requestedKeys = [...hasMoreKeys].filter(key =>
        [...chainIds].some(chainId => key.startsWith(`${chainId}:`))
      )
      if (targets.length !== requestedKeys.length) {
        throw new Error('EVM history address is unavailable')
      }
    }

    const MAX_CONCURRENCY = 3
    for (let i = 0; i < targets.length; i += MAX_CONCURRENCY) {
      const batch = targets.slice(i, i + MAX_CONCURRENCY)
      const results = await Promise.allSettled(
        batch.map(async ({ source, kind, address }) => {
          if (kind === 'cache' && historyPageCount > 1)
            throw new Error('EVM history source is unavailable')
          return source.readAddressActivity({ scope, address, historyPageCount })
        })
      )
      for (let j = 0; j < results.length; j++) {
        const r = results[j]
        if (r.status === 'fulfilled') {
          for (const item of r.value) {
            items.push(scopeEvmActivityMode(item, batch[j].accountMode))
          }
        } else {
          if (historyPageCount > 1) throw r.reason
          items.push(
            ...filterItemsForChain(fallbackItems, batch[j].chainId).filter(item =>
              batch[j].accountMode === 'private'
                ? item.accountMode === 'private'
                : item.accountMode !== 'private'
            )
          )
          console.warn(
            `[Activity] EVM ${batch[j].chainId} history failed: ${r.reason instanceof Error ? r.reason.name : 'UnknownError'}`
          )
        }
      }
    }
    if (accountMode !== 'main' && !addresses.privateAddress) {
      items.push(
        ...fallbackItems.filter(
          item =>
            item.accountMode === 'private' &&
            [...chainIds].some(chainId => activityItemIncludesChain(item, chainId))
        )
      )
    }
    for (const result of await baseAcrossResults) {
      if (result.status !== 'fulfilled') continue
      for (const item of result.value.items) {
        items.push(scopeEvmActivityMode(item, result.value.selected.accountMode))
      }
    }
    if (onHistoryRead && historyPageCount === 1) {
      const records = await listEvmHistoryCacheByScope(scope).catch(() => [])
      for (const record of records) {
        if (
          !chainIds.has(record.chainId) ||
          record.successfulSyncAt === null ||
          record.baseAcrossCursor
        ) {
          continue
        }
        const selected = selectedAddresses.find(entry => entry.address === record.address)
        if (selected) onHistoryRead(scope, record.chainId, selected.accountMode)
      }
    }
    if (onTokenReceipts && !locked && historyPageCount === 1) {
      const receipts = incomingEvmTokenReceipts(items, fallbackItems, addresses)
      if (receipts.length) void onTokenReceipts(scope, addresses.main, receipts).catch(() => {})
    }
    return historyPageCount > 1
      ? mergeActivityHistoryItems([], items, 10_000)
      : Object.freeze(items)
  }

  const loadCachedEvmItems = async (
    scope: ActivityScope,
    accountMode: 'main' | 'private' | 'all',
    chainIds: ReadonlySet<string>
  ): Promise<HistorySnapshot> => {
    const empty = {
      items: Object.freeze([]),
      retryAfterByChainId: Object.freeze({}),
      hasMoreByChainId: new Set<string>(),
      hasMoreKeys: new Set<string>()
    }
    const account = await resolveEvmExecutionAddresses(
      storageRepository,
      scope,
      chainIds,
      () => accountMode !== 'main',
      true
    )
    if (!account) return empty
    const records = await listEvmHistoryCacheByScope(scope)
    const items: ActivityItem[] = []
    const retryAfterByChainId: Record<string, number> = {}
    const hasMoreByChainId = new Set<string>()
    const hasMoreKeys = new Set<string>()
    for (const record of records) {
      if (!chainIds.has(record.chainId)) continue
      const mode = record.address === account.main ? 'main' : 'private'
      if (
        mode === 'private' &&
        !account.canInferPrivate &&
        record.address !== account.privateAddress
      )
        continue
      if (accountMode !== 'all' && mode !== accountMode) continue
      if (record.successfulSyncAt !== null && !record.baseAcrossCursor) {
        onHistoryRead?.(scope, record.chainId, mode)
      }
      if (record.hasMore) {
        hasMoreByChainId.add(record.chainId)
        hasMoreKeys.add(`${record.chainId}:${record.address}`)
      }
      retryAfterByChainId[record.chainId] = Math.min(
        retryAfterByChainId[record.chainId] ?? Number.MAX_SAFE_INTEGER,
        record.retryAfter
      )
      for (const item of removeSupersededEvmReceipts(record.items)) {
        items.push(scopeEvmActivityMode(item, mode))
      }
    }
    return Object.freeze({
      items: Object.freeze(items),
      retryAfterByChainId,
      hasMoreByChainId,
      hasMoreKeys
    })
  }

  const reader: HistoryReader = { readCache: loadCachedEvmItems, refresh }
  const createReader: HistoryProvider['createReader'] = chain =>
    evmHistory.chainIds.has(chain.id) ? reader : undefined

  const readPrivateAddress =
    evmHistory.chainIds.size > 0
      ? async (scope: ActivityScope, localGraphs: readonly TransactionGraph[]) => {
          const account = await resolveEvmExecutionAddresses(
            storageRepository,
            scope,
            evmHistory.chainIds,
            () => true
          )
          if (account?.privateAddress) return account.privateAddress
          if (!account?.canInferPrivate) return null
          return inferPrivateExecutionAddressFromLocalGraphs(localGraphs, scope, account.main)
        }
      : undefined

  return { createReader, readPrivateAddress, refreshSwapReceipt }
}
