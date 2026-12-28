import { mergeActivityHistoryItems, type ActivityScope } from '@/core/activity'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import type { HistoryProvider, HistoryReader } from '@/core/chains/contracts/history'
import type { TransactionGraph } from '@/core/transactions/domain'
import type { configureBitcoinHistory } from '@/infrastructure/activity/configured-history-sources'
import {
  BITCOIN_ACTIVITY_HISTORY_LIMITS,
  IndexedDbBitcoinDiscoveryRepository,
  isActiveBitcoinAddressObservation,
  bitcoinDiscoveryAccountRoot,
  loadActiveBitcoinDiscoveryContext,
  type BitcoinDiscoveryState
} from '@/infrastructure/chains/bitcoin'
import { formatLogError, logger } from '@/lib/logger'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { ACTIVITY_HISTORY_CACHE_ITEM_LIMIT } from '../../activity/activity-history-cache'
import type { HistoryReaderContext } from '../../activity/history-bindings'
import { getBitcoinAccountPreferences } from './bitcoin-account-preferences'

function bitcoinActivityCachePartition(addressType: BitcoinSupportedAddressType): string {
  return `active-address-${addressType}-v2`
}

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

export function createBitcoinActivityReader(
  { bitcoinNetwork, bitcoinHistory }: ReturnType<typeof configureBitcoinHistory>,
  { storageRepository, onHistoryRead }: HistoryReaderContext
) {
  const accountPreferences = getBitcoinAccountPreferences()
  const bitcoinDiscovery = bitcoinHistory ? new IndexedDbBitcoinDiscoveryRepository() : undefined
  const addressTypeFor = (scope: ActivityScope) =>
    accountPreferences.get({ network: DEFAULT_NETWORK, ...scope })
  const readPartition = async (scope: ActivityScope) =>
    bitcoinActivityCachePartition(await addressTypeFor(scope))

  const reader: HistoryReader = {
    refresh: async ({ scope, fallback: fallbackItems, partition }) => {
      const addressType = await addressTypeFor(scope)
      if (!partition.split('.').includes(bitcoinActivityCachePartition(addressType))) {
        return fallbackItems
      }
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
  }

  const createReader: HistoryProvider['createReader'] = chain =>
    bitcoinHistory && chain.id === bitcoinNetwork.chainId ? reader : undefined

  async function filterLocalGraphs(
    scope: ActivityScope,
    graphs: readonly TransactionGraph[]
  ): Promise<readonly TransactionGraph[]> {
    if (!bitcoinDiscovery) return graphs
    const context = await loadActiveBitcoinDiscoveryContext(
      storageRepository,
      bitcoinNetwork.chainId
    )
    if (
      !context ||
      context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
      context.chainAccount.scope.accountId !== scope.accountId
    ) {
      return filterLocalGraphsForActiveBitcoinAddress(graphs, bitcoinNetwork.chainId, new Set())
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
    return filterLocalGraphsForActiveBitcoinAddress(graphs, bitcoinNetwork.chainId, ownedAddresses)
  }

  return { createReader, readPartition, filterLocalGraphs }
}
