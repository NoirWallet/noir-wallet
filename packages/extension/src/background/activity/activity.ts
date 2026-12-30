import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { EvmTokenReceipt } from '@/services/tokens/detected-evm-asset-coordinator'
import {
  hasExternalShieldDepositFunding,
  isLegacyShieldWithdrawActivityGraph,
  isLegacyUnifiedZecMoveActivityGraph,
  projectConfidentialAppFeeRejection,
  projectExternalShieldDepositActivityGraph,
  projectLegacyShieldWithdrawActivityGraph,
  projectLegacyUnifiedZecSwapActivityGraph,
  projectShieldDepositSettlement
} from '@/services/shield'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { registerHistoryReaders } from '@/infrastructure/chains/readers'
import { resolveChainAccount } from '@/core/chains/registry/account'
import {
  activityItemIncludesChain,
  itemsForChains,
  readHistorySources
} from '@/services/activity/supplemental-history'
import { isStoredAccountNetworkEnabledForSource } from '@/lib/wallet-metadata-storage'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveKeyDomain } from '@/core/accounts/application'
import { mergeActivityHistoryItems, type ActivityItem, type ActivityScope } from '@/core/activity'
import type { TransactionGraph } from '@/core/transactions/domain'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { getZcashChainId } from '@/core/chains/registry/product-chain-definitions'
import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import type { HistoryProvider } from '@/core/chains/contracts/history'
import { ActivityCoordinator } from '@/services/activity/activity-coordinator'
import { gasStationFundingIncomingHashes } from '@/core/gas-station/funding-task'
import { retireGasStationFundingActivity } from '../gas-station/gas-station-funding-activity'
import { readGasStationFundingTasks } from '../gas-station/gas-station-funding-task'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { loadTransactions } from '@/lib/indexed-db'
import { ACTIVITY_HISTORY_CACHE_ITEM_LIMIT, ActivityHistoryCache } from './activity-history-cache'
import { createActivityReaders } from './activity-readers'
import {
  loadMempoolActivity,
  type LocalReceiptContext
} from '../chains/zcash/zcash-mempool-activity'
import { ChromeConfidentialFundingStore } from '../confidential/confidential-funding-store'
import { recoverRheaWithdrawActivity } from '../swap/rhea/rhea-swap'

export function createBackgroundActivityCoordinator(
  loadLocalReceiptContext: (scope: ActivityScope) => Promise<LocalReceiptContext | undefined>,
  endpointSettings?: ChainEndpointSettings,
  onHistoryRead?: (scope: ActivityScope, chainId: string, mode?: 'main' | 'private') => void,
  discoverZcashReceipts?: (scope: ActivityScope) => Promise<void>,
  onSwapReceiptObserved?: () => void,
  readNearPrivateExecutionAddress?: (
    scope: ActivityScope,
    chainId: string
  ) => Promise<string | null>,
  onTokenReceipts?: (
    scope: ActivityScope,
    main: string,
    receipts: readonly EvmTokenReceipt[]
  ) => Promise<void>
) {
  const storageRepository = new IndexedDbStorageV2Repository()
  const transactionRepository = new IndexedDbTransactionRepository()
  const historyCache = new ActivityHistoryCache(DEFAULT_NETWORK)
  const product = createInitialProductChainRegistry(DEFAULT_NETWORK)
  const chains = createAddressGatedChainRegistry(
    product,
    product
      .list()
      .flatMap(chain =>
        __ENABLED_CHAIN_FEATURE_FLAGS__.includes(chain.featureFlag) ? [chain.featureFlag] : []
      )
  )
  const { providers, refreshSwapReceipt } = createActivityReaders({
    chains,
    endpointSettings,
    storageRepository,
    onHistoryRead,
    onSwapReceiptObserved,
    onTokenReceipts,
    isHistoryActive: async (scope, chainId) =>
      (await activeHistory(scope)).some(entry => entry.chain.id === chainId),
    readNearPrivateExecutionAddress
  })
  const registrations = registerHistoryReaders(chains, providers)
  const historyProviders: readonly HistoryProvider[] = Object.values(providers)

  async function readPartition(scope: ActivityScope) {
    const parts = await Promise.all(
      historyProviders.flatMap(provider =>
        provider.readPartition ? [provider.readPartition(scope)] : []
      )
    )
    return parts.join('.') || 'default'
  }

  async function loadPrivateExecutionAddresses(
    scope: ActivityScope,
    graphs: readonly TransactionGraph[]
  ) {
    const addresses: string[] = []
    for (const provider of historyProviders) {
      if (!provider.readPrivateAddress) continue
      const address = await provider.readPrivateAddress(scope, graphs)
      if (address) addresses.push(address)
    }
    return Object.freeze(addresses)
  }

  async function activeHistory(scope: ActivityScope) {
    const snapshot = await readActiveStorageV2Snapshot(storageRepository)
    const active = snapshot?.manifest.activeAccount
    if (
      !snapshot ||
      active?.keyDomainId !== scope.keyDomainId ||
      active.accountId !== scope.accountId
    )
      return []
    const account = snapshot.accounts.find(
      item => item.keyDomainId === scope.keyDomainId && item.id === scope.accountId
    )
    if (!account) return []
    const { source } = resolveKeyDomain(snapshot.keyDomains, scope.keyDomainId)
    const available = new Set(
      snapshot.chainAccounts
        .filter(
          item =>
            item.scope.keyDomainId === scope.keyDomainId && item.scope.accountId === scope.accountId
        )
        .map(item => item.scope.chainId)
    )
    const checked = await Promise.all(
      registrations.map(async registration => {
        const { chain } = registration
        if (!available.has(chain.id)) return null
        const enabled = await isStoredAccountNetworkEnabledForSource(
          source,
          scope.keyDomainId,
          scope.accountId,
          DEFAULT_NETWORK,
          chain.family,
          chain.id
        )
        const authorized = resolveChainAccount(
          chains,
          {
            ...scope,
            network: DEFAULT_NETWORK,
            chainId: chain.id,
            source,
            enabled
          },
          chain.family
        )
        return authorized ? registration : null
      })
    )
    return checked.filter(item => item !== null)
  }

  const supplementalRefreshes = new Map<string, Promise<readonly ActivityItem[]>>()

  const readSources = async (scope: ActivityScope, mode: 'main' | 'private' | 'all') => {
    const [active, partition] = await Promise.all([activeHistory(scope), readPartition(scope)])
    const shared = await historyCache.read(scope, partition).catch(() => null)
    const sources = await readHistorySources(active, scope, mode, shared)
    return { partition, shared, sources }
  }

  const loadSupplementalItems = async (
    scope: ActivityScope,
    accountMode: 'main' | 'private' | 'all',
    chainIds?: readonly string[],
    historyPageCount = 1
  ): Promise<readonly ActivityItem[]> => {
    const { partition, shared, sources } = await readSources(scope, accountMode)
    const cachedItems = mergeActivityHistoryItems(
      [],
      sources.flatMap(source => source.items),
      10_000
    )
    const now = Date.now()
    const selected = sources.flatMap(source => {
      const ids = [...source.chainIds].filter(
        id => (!chainIds || chainIds.includes(id)) && source.stale(id, now, historyPageCount)
      )
      return ids.length ? [{ source, ids }] : []
    })
    if (!selected.length) return cachedItems
    const staleChainIds = selected.flatMap(entry => entry.ids)
    const refreshScopeKey = JSON.stringify([scope.keyDomainId, scope.accountId, partition])
    const refreshKey =
      refreshScopeKey + JSON.stringify([accountMode, staleChainIds.sort(), historyPageCount])
    const existingRefresh = supplementalRefreshes.get(refreshKey)
    if (existingRefresh) return existingRefresh
    const priorRefreshes = [...supplementalRefreshes]
      .filter(([key]) => key.startsWith(refreshScopeKey))
      .map(([, work]) => work)
    if (priorRefreshes.length) {
      await Promise.allSettled(priorRefreshes)
      return loadSupplementalItems(scope, accountMode, chainIds, historyPageCount)
    }

    const refresh = (async () => {
      const results = await Promise.all(
        selected.map(async ({ source, ids }) => {
          const items = await source.refresh(new Set(ids), historyPageCount, partition)
          return { source, ids, items }
        })
      )
      const latest = await historyCache.read(scope, partition).catch(() => shared)
      const sharedChainIds = new Set(
        sources.filter(source => !source.reader.readCache).flatMap(source => [...source.chainIds])
      )
      const retained = mergeActivityHistoryItems(
        cachedItems,
        itemsForChains(latest?.items ?? [], sharedChainIds),
        10_000
      ).filter(item => !staleChainIds.some(id => activityItemIncludesChain(item, id)))
      const committed = mergeActivityHistoryItems(
        retained,
        results.flatMap(result => result.items),
        10_000
      )
      const sharedResults = results.filter(result => !result.source.reader.readCache)
      if (sharedResults.length && (await readPartition(scope)) === partition) {
        const refreshedIds = sharedResults.flatMap(result => result.ids)
        const retainedShared = (latest?.items ?? []).filter(
          item => !refreshedIds.some(id => activityItemIncludesChain(item, id))
        )
        const refreshedAt = Date.now()
        await historyCache
          .write(
            scope,
            {
              ...latest?.refreshedAtByChainId,
              ...Object.fromEntries(refreshedIds.map(id => [id, refreshedAt]))
            },
            mergeActivityHistoryItems(
              retainedShared,
              sharedResults.flatMap(result => result.items),
              ACTIVITY_HISTORY_CACHE_ITEM_LIMIT
            ),
            partition
          )
          .catch(error =>
            console.warn(
              '[Activity] History cache write failed:',
              error instanceof Error ? error.name : 'UnknownError'
            )
          )
      }
      return committed
    })().finally(() => supplementalRefreshes.delete(refreshKey))
    supplementalRefreshes.set(refreshKey, refresh)
    return refresh
  }

  const loadCachedSupplementalItems = async (
    scope: ActivityScope,
    mode: 'main' | 'private' | 'all'
  ) => {
    const { sources } = await readSources(scope, mode)
    return mergeActivityHistoryItems(
      [],
      sources.flatMap(source => source.items),
      10_000
    )
  }

  const loadSupplementalHasMore = async (
    scope: ActivityScope,
    mode: 'main' | 'private' | 'all',
    chainIds?: readonly string[]
  ) => {
    const active = await activeHistory(scope)
    const sources = await readHistorySources(
      active.filter(entry => entry.reader.readCache),
      scope,
      mode,
      null
    )
    return sources.some(source =>
      [...source.chainIds].some(
        id => (!chainIds || chainIds.includes(id)) && source.hasMore?.has(id)
      )
    )
  }

  const filterLocalGraphs = async (
    scope: ActivityScope,
    graphs: readonly TransactionGraph[],
    privateExecutionAddresses: readonly string[]
  ): Promise<readonly TransactionGraph[]> => {
    const fundingStore = new ChromeConfidentialFundingStore()
    const hasExternalRecords = graphs.some(
      graph =>
        (graph.root.status === 'created' || graph.root.status === 'failed') &&
        graph.root.id.startsWith('tx:confidential-external:')
    )
    const fundingIds = graphs
      .filter(
        graph =>
          (graph.root.status === 'final' && graph.root.intent?.shield?.operation === 'deposit') ||
          (graph.root.status === 'failed' && graph.root.intent?.shield !== undefined) ||
          isLegacyUnifiedZecMoveActivityGraph(graph) ||
          (privateExecutionAddresses.length > 0 && isLegacyShieldWithdrawActivityGraph(graph))
      )
      .map(graph => graph.root.id)
    const [externalRecords, fundingPlans, recoveredGraphs] = await Promise.all([
      hasExternalRecords ? fundingStore.listExternalDeposits().catch(() => []) : [],
      fundingStore.getPlansForTransactions(fundingIds).catch(() => new Map()),
      Promise.all(graphs.map(graph => recoverRheaWithdrawActivity(graph).catch(() => graph)))
    ])
    const externalByTransactionId = new Map(
      externalRecords
        .filter(
          record =>
            record.network === DEFAULT_NETWORK &&
            record.keyDomainId === scope.keyDomainId &&
            record.accountId === scope.accountId
        )
        .map(record => [record.transactionId, record] as const)
    )
    const projectedGraphs: TransactionGraph[] = []
    for (const graph of recoveredGraphs) {
      const record = externalByTransactionId.get(graph.root.id)
      if (
        graph.root.status === 'created' &&
        graph.root.id.startsWith('tx:confidential-external:') &&
        (!record || !hasExternalShieldDepositFunding(record))
      )
        continue
      if (record) {
        projectedGraphs.push(projectExternalShieldDepositActivityGraph(graph, record))
        continue
      }
      const plan = fundingPlans.get(graph.root.id)
      if (isLegacyUnifiedZecMoveActivityGraph(graph)) {
        projectedGraphs.push(projectLegacyUnifiedZecSwapActivityGraph(graph, plan, DEFAULT_NETWORK))
        continue
      }
      const routed =
        graph.root.intent?.shield?.operation === 'deposit'
          ? projectShieldDepositSettlement(graph, plan, DEFAULT_NETWORK)
          : projectLegacyShieldWithdrawActivityGraph(
              graph,
              plan,
              DEFAULT_NETWORK,
              privateExecutionAddresses
            )
      projectedGraphs.push(projectConfidentialAppFeeRejection(routed, plan, DEFAULT_NETWORK))
    }
    let visibleGraphs: readonly TransactionGraph[] = projectedGraphs
    for (const provider of historyProviders) {
      if (provider.filterLocalGraphs) {
        visibleGraphs = await provider.filterLocalGraphs(scope, visibleGraphs)
      }
    }
    return visibleGraphs
  }

  const coordinator = new ActivityCoordinator({
    loadProvisionalItems: async (scope, history, records) =>
      loadMempoolActivity(
        DEFAULT_NETWORK,
        scope,
        history,
        records,
        await loadLocalReceiptContext(scope)
      ),
    storageRepository,
    transactionRepository,
    loadZcashTransactions: async (scope, options) => {
      const network = DEFAULT_NETWORK
      if (
        options.includeSupplemental !== false &&
        (!options.chainIds || options.chainIds.includes(getZcashChainId(network)))
      ) {
        await discoverZcashReceipts?.(scope).catch(() => {})
      }
      return loadTransactions(buildAccountKey(network, scope.keyDomainId, scope.accountId))
    },
    loadSupplementalItems,
    loadCachedSupplementalItems,
    loadSupplementalHasMore,
    loadPrivateExecutionAddresses,
    filterLocalGraphs,
    loadHiddenIncomingHashes: async scope =>
      gasStationFundingIncomingHashes(await readGasStationFundingTasks(), scope),
    prepareRead: async scope => {
      try {
        for (const task of await readGasStationFundingTasks()) {
          if (
            task.status === 'completed' &&
            task.keyDomainId === scope.keyDomainId &&
            task.accountId === scope.accountId
          ) {
            await retireGasStationFundingActivity(transactionRepository, task)
          }
        }
      } catch (error) {
        console.warn(
          'Activity Gas Station placeholder cleanup failed',
          error instanceof Error ? error.name : 'UnknownError'
        )
      }
    }
  })
  return Object.assign(coordinator, { refreshSwapReceipt })
}
