import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  incomingEvmTokenReceipts,
  type EvmTokenReceipt
} from '@/services/tokens/detected-evm-asset-coordinator'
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
import { registerHistoryReaders } from '@/infrastructure/chains/chain-adapters'
import type { HistoryReader, HistorySnapshot } from '@/infrastructure/activity/history-reader'
import {
  activityItemIncludesChain,
  itemsForChains,
  readHistorySources
} from '@/services/activity/supplemental-history'
import { isStoredAccountNetworkEnabledForSource } from '@/lib/wallet-metadata-storage'
import { accountIdentityReaders } from '../account/account-networks'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { keySourceSupportsChainFamily, resolveKeyDomain } from '@/core/accounts/application'
import {
  inferPrivateExecutionAddressFromLocalGraphs,
  mergeActivityHistoryItems,
  type ActivityItem,
  type ActivityScope
} from '@/core/activity'
import type { TransactionGraph } from '@/core/transactions/domain'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { getZcashChainId } from '@/core/chains/registry/product-chain-definitions'
import {
  ActivityCoordinator,
  createConfiguredActivityHistorySources
} from '@/infrastructure/activity'
import { gasStationFundingIncomingHashes } from '@/core/gas-station/funding-task'
import { readGasStationFundingTasks } from '../gas-station/gas-station-funding-task'
import {
  BITCOIN_ACTIVITY_HISTORY_LIMITS,
  IndexedDbBitcoinDiscoveryRepository,
  isActiveBitcoinAddressObservation,
  bitcoinDiscoveryAccountRoot,
  loadActiveBitcoinDiscoveryContext,
  type BitcoinDiscoveryState
} from '@/infrastructure/chains/bitcoin'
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
import type { StorageV2ReadRepository } from '@/ports/repositories'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { loadTransactions } from '@/lib/indexed-db'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import { formatLogError, logger } from '@/lib/logger'
import { ACTIVITY_HISTORY_CACHE_ITEM_LIMIT, ActivityHistoryCache } from './activity-history-cache'
import { getBitcoinAccountPreferences } from '../chains/bitcoin/bitcoin-account-preferences'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { credentialSession } from '../wallet/credential-session'
import { ChromeConfidentialFundingStore } from '../confidential/confidential-funding-store'
import { recoverRheaWithdrawActivity } from '../swap/rhea/rhea-swap'
import {
  loadMempoolActivity,
  type LocalReceiptContext
} from '../chains/zcash/zcash-mempool-activity'

function bitcoinActivityCachePartition(addressType: BitcoinSupportedAddressType): string {
  return `active-address-${addressType}-v2`
}

type ActivityStorageRepository = Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>

export function filterLocalGraphsForActiveBitcoinAddress(
  graphs: readonly TransactionGraph[],
  bitcoinChainId: string,
  ownedAddresses: ReadonlySet<string>
): readonly TransactionGraph[] {
  return Object.freeze(
    graphs.filter(graph => {
      const hasBitcoinOrigin = graph.segments.some(
        segment =>
          segment.role === 'origin' &&
          segment.target.kind === 'onchain' &&
          segment.target.chainId === bitcoinChainId
      )
      if (!hasBitcoinOrigin) return true
      const intent = graph.root.intent
      return [intent?.sender, intent?.recipient].some(
        party => party?.chainId === bitcoinChainId && ownedAddresses.has(party.address)
      )
    })
  )
}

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

async function resolveChainAddress(
  storageRepository: ActivityStorageRepository,
  scope: ActivityScope,
  family: 'solana' | 'near',
  chainId: string
): Promise<string | null> {
  const pointer = await storageRepository.getActivePointer()
  if (!pointer) return null
  const snapshot = await storageRepository.getSnapshot(pointer.generationId)
  if (!snapshot) return null
  try {
    const resolved = resolveKeyDomain(snapshot.keyDomains, scope.keyDomainId)
    if (!keySourceSupportsChainFamily(resolved.source, family)) return null
  } catch {
    return null
  }
  const chainAccount = snapshot.chainAccounts.find(
    candidate =>
      candidate.scope.keyDomainId === scope.keyDomainId &&
      candidate.scope.accountId === scope.accountId &&
      candidate.scope.chainId === chainId &&
      candidate.identity.kind === 'account-identifier'
  )
  return chainAccount?.identity.value ?? null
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

function solanaSignature(item: ActivityItem): string | null {
  const prefix = 'rpc:solana:'
  return item.id.startsWith(prefix) ? item.id.slice(prefix.length) : null
}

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

export function retainedAfterNearRpcRefresh(
  items: readonly ActivityItem[],
  refreshedMode: 'main' | 'private',
  freshItems: readonly ActivityItem[]
): readonly ActivityItem[] {
  const freshHashes = new Set(freshItems.flatMap(nearRpcTransactionHashes))
  return items.filter(item => {
    if (!isNearRpcHistoryItem(item)) return true
    const isPrivate = item.accountMode === 'private'
    const inRefreshedMode = refreshedMode === 'private' ? isPrivate : !isPrivate
    if (!inRefreshedMode) return true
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

export function createBackgroundActivityCoordinator(
  loadLocalReceiptContext: (scope: ActivityScope) => Promise<LocalReceiptContext | undefined>,
  bitcoinCustomRpcUrl?: string,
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
  const historyCache = new ActivityHistoryCache(DEFAULT_NETWORK)
  const accountPreferences = getBitcoinAccountPreferences()
  const {
    registry,
    bitcoinNetwork,
    bitcoinHistory,
    evmHistory,
    baseAcrossHistory,
    solanaNetwork,
    solanaHistory,
    nearNetwork,
    nearHistory
  } = createConfiguredActivityHistorySources({
    network: DEFAULT_NETWORK,
    enabledChainFeatureFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    bitcoinCustomRpcUrl,
    endpointSettings
  })
  const bitcoinDiscovery = bitcoinHistory ? new IndexedDbBitcoinDiscoveryRepository() : undefined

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
        const enabled = await activeHistory(scope)
        if (!enabled.some(entry => entry.chain.id === chainId)) return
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

  const loadBitcoinItems = async (
    scope: ActivityScope,
    fallbackItems: readonly ActivityItem[],
    addressType: BitcoinSupportedAddressType
  ): Promise<readonly ActivityItem[]> => {
    if (!bitcoinDiscovery || !bitcoinHistory) return Object.freeze([])
    try {
      const context = await loadActiveBitcoinDiscoveryContext(
        storageRepository,
        bitcoinNetwork.chainId
      )
      if (
        !context ||
        context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
        context.chainAccount.scope.accountId !== scope.accountId
      ) {
        return Object.freeze([])
      }
      const state: BitcoinDiscoveryState | null = await bitcoinDiscovery.get({
        chainAccount: context.chainAccount,
        accountIndex: context.accountIndex
      })
      if (!state) return Object.freeze([])
      const accountRoot = bitcoinDiscoveryAccountRoot(context)
      const selectedObservations = state.observations.filter(observation =>
        isActiveBitcoinAddressObservation(observation, addressType, accountRoot)
      )
      const observations = [...selectedObservations].sort(
        (left, right) =>
          right.derived.addressIndex - left.derived.addressIndex ||
          Number(right.derived.change) - Number(left.derived.change) ||
          left.derived.addressType.localeCompare(right.derived.addressType)
      )
      const fresh = await bitcoinHistory.readAddressActivity({
        scope,
        ownedAddresses: selectedObservations.map(observation => observation.derived.address),
        historyAddresses: observations
          .filter(observation => observation.activity.used)
          .slice(0, BITCOIN_ACTIVITY_HISTORY_LIMITS.addresses)
          .map(observation => observation.derived.address)
      })
      onHistoryRead?.(scope, bitcoinNetwork.chainId)
      return mergeActivityHistoryItems(fallbackItems, fresh, ACTIVITY_HISTORY_CACHE_ITEM_LIMIT)
    } catch (error) {
      logger.warn(
        `Bitcoin activity refresh failed: ${formatLogError(error)}`,
        scope.keyDomainId,
        scope.accountId
      )
      return fallbackItems
    }
  }

  const loadEvmItems = async (
    scope: ActivityScope,
    accountMode: 'main' | 'private' | 'all',
    chainIds: ReadonlySet<string>,
    fallbackItems: readonly ActivityItem[],
    historyPageCount = 1,
    hasMoreKeys: ReadonlySet<string> = new Set()
  ): Promise<readonly ActivityItem[]> => {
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

  const loadSolanaItems = async (
    scope: ActivityScope,
    fallbackItems: readonly ActivityItem[]
  ): Promise<readonly ActivityItem[]> => {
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

  const loadNearItems = async (
    scope: ActivityScope,
    fallbackItems: readonly ActivityItem[]
  ): Promise<readonly ActivityItem[]> => {
    if (!nearHistory || DEFAULT_NETWORK !== 'mainnet') return Object.freeze([])
    const address = await resolveChainAddress(storageRepository, scope, 'near', nearNetwork.chainId)
    if (!address) return Object.freeze([])
    const privateAddress = readNearPrivateExecutionAddress
      ? await readNearPrivateExecutionAddress(scope, nearNetwork.chainId)
          .then(value =>
            value && value !== address && /^[0-9a-f]{64}$/.test(value) ? value : null
          )
          .catch(() => null)
      : null
    try {
      const mainItems = await nearHistory.readAddressActivity({ scope, address })
      onHistoryRead?.(scope, nearNetwork.chainId, 'main')
      let retained = retainedAfterNearRpcRefresh(fallbackItems, 'main', mainItems)
      let privateItems: readonly ActivityItem[] = []
      if (privateAddress) {
        try {
          privateItems = withNearPrivateAccountMode(
            await nearHistory.readAddressActivity({ scope, address: privateAddress })
          )
          onHistoryRead?.(scope, nearNetwork.chainId, 'private')
          retained = retainedAfterNearRpcRefresh(retained, 'private', privateItems)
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

  const addressTypeFor = (scope: ActivityScope) =>
    accountPreferences.get({ network: DEFAULT_NETWORK, ...scope })
  const evmReader: HistoryReader = {
    readCache: loadCachedEvmItems,
    refresh: ({ scope, mode, chainIds, fallback, pageCount, hasMoreKeys }) =>
      loadEvmItems(scope, mode, chainIds, fallback, pageCount, hasMoreKeys)
  }
  const registrations = registerHistoryReaders(registry, {
    evm: chain => (evmHistory.chainIds.has(chain.id) ? evmReader : undefined),
    bitcoin: chain =>
      bitcoinHistory && chain.id === bitcoinNetwork.chainId
        ? {
            refresh: async ({ scope, fallback, partition }) => {
              const addressType = await addressTypeFor(scope)
              if (bitcoinActivityCachePartition(addressType) !== partition) return fallback
              return loadBitcoinItems(scope, fallback, addressType)
            }
          }
        : undefined,
    solana: chain =>
      solanaHistory && chain.id === solanaNetwork.chainId
        ? {
            refresh: ({ scope, fallback }) => loadSolanaItems(scope, fallback)
          }
        : undefined,
    near: chain =>
      nearHistory && chain.id === nearNetwork.chainId
        ? {
            refresh: ({ scope, fallback }) => loadNearItems(scope, fallback)
          }
        : undefined
  })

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
        if (!available.has(chain.id) || !keySourceSupportsChainFamily(source, chain.family))
          return null
        const enabled = await isStoredAccountNetworkEnabledForSource(
          source,
          scope.keyDomainId,
          scope.accountId,
          DEFAULT_NETWORK,
          chain.family,
          chain.id
        )
        const capabilities = registry.capabilities(
          {
            ...scope,
            network: DEFAULT_NETWORK,
            chainId: chain.id,
            source,
            accountIndex: account.accountIndex,
            enabled
          },
          chain.family
        )
        return capabilities ? registration : null
      })
    )
    return checked.filter(item => item !== null)
  }

  const supplementalRefreshes = new Map<string, Promise<readonly ActivityItem[]>>()

  const readSources = async (scope: ActivityScope, mode: 'main' | 'private' | 'all') => {
    const [active, addressType] = await Promise.all([activeHistory(scope), addressTypeFor(scope)])
    const partition = bitcoinActivityCachePartition(addressType)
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
      if (
        sharedResults.length &&
        bitcoinActivityCachePartition(await addressTypeFor(scope)) === partition
      ) {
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
    if (!bitcoinDiscovery) return projectedGraphs
    const context = await loadActiveBitcoinDiscoveryContext(
      storageRepository,
      bitcoinNetwork.chainId
    )
    if (
      !context ||
      context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
      context.chainAccount.scope.accountId !== scope.accountId
    ) {
      return filterLocalGraphsForActiveBitcoinAddress(
        projectedGraphs,
        bitcoinNetwork.chainId,
        new Set()
      )
    }
    const [state, addressType] = await Promise.all([
      bitcoinDiscovery.get({
        chainAccount: context.chainAccount,
        accountIndex: context.accountIndex
      }),
      accountPreferences.get({
        network: DEFAULT_NETWORK,
        keyDomainId: scope.keyDomainId,
        accountId: scope.accountId
      })
    ])
    const accountRoot = bitcoinDiscoveryAccountRoot(context)
    const ownedAddresses = new Set(
      (state?.observations ?? [])
        .filter(observation =>
          isActiveBitcoinAddressObservation(observation, addressType, accountRoot)
        )
        .map(observation => observation.derived.address)
    )
    return filterLocalGraphsForActiveBitcoinAddress(
      projectedGraphs,
      bitcoinNetwork.chainId,
      ownedAddresses
    )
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
    transactionRepository: new IndexedDbTransactionRepository(),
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
    ...(evmHistory.chainIds.size > 0 || readNearPrivateExecutionAddress
      ? {
          loadPrivateExecutionAddresses: async (
            scope: ActivityScope,
            localGraphs: readonly TransactionGraph[]
          ) => {
            const nearPrivateAddress = readNearPrivateExecutionAddress
              ? await readNearPrivateExecutionAddress(scope, nearNetwork.chainId)
                  .then(value => (value && /^[0-9a-f]{64}$/.test(value) ? value : null))
                  .catch(error => {
                    logger.warn(
                      `Activity NEAR private address lookup failed: ${formatLogError(error)}`,
                      scope.keyDomainId,
                      scope.accountId
                    )
                    return null
                  })
              : null
            const withNearPrivateAddress = (addresses: readonly string[]) =>
              Object.freeze([...addresses, ...(nearPrivateAddress ? [nearPrivateAddress] : [])])
            if (evmHistory.chainIds.size === 0) return withNearPrivateAddress([])
            const account = await resolveEvmExecutionAddresses(
              storageRepository,
              scope,
              evmHistory.chainIds,
              () => true
            )
            if (account?.privateAddress) return withNearPrivateAddress([account.privateAddress])
            if (!account?.canInferPrivate) return withNearPrivateAddress([])
            const inferred = inferPrivateExecutionAddressFromLocalGraphs(
              localGraphs,
              scope,
              account.main
            )
            return withNearPrivateAddress(inferred ? [inferred] : [])
          }
        }
      : {}),
    filterLocalGraphs,
    loadHiddenIncomingHashes: async scope =>
      gasStationFundingIncomingHashes(await readGasStationFundingTasks(), scope)
  })
  return Object.assign(coordinator, { refreshSwapReceipt })
}
