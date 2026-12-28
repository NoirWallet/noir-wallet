import type { EvmNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  createAssetRegistry,
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  filterAssetDefinitionsForChains,
  getBundledInitialProductAssetDefinitions,
  parseChainId,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import { registerBalanceReaders } from '@/infrastructure/chains/readers'
import { createNearSupplementalAssetRegistry } from '@/infrastructure/chains/near/near-supplemental-asset-registry'
import { UnifiedPortfolioCoordinator } from '@/services/portfolio/unified-portfolio-coordinator'
import {
  BackgroundPortfolioService,
  type BackgroundPortfolioServiceOptions
} from '@/services/portfolio/background-portfolio-service'
import type { PortfolioReadModel } from '@/core/portfolio'
import {
  DEFAULT_CHAIN_ENDPOINT_SETTINGS,
  getChainEndpointRuntimeKey
} from '@/core/chains/chain-endpoint-settings'
import { parseAccountId, type ChainAccount } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  IndexedDbPortfolioCacheRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import { useWalletStore } from '@/store/wallet-store'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { createPortfolioReaderContext } from './portfolio-readers'
import {
  isStoredAccountNetworkEnabled,
  withUndeletedWalletAccountMetadata
} from '@/lib/wallet-metadata-storage'

export function createBackgroundPortfolioCoordinator(
  evmNetworks: readonly EvmNetworkConfig[],
  customEvmNetworks: readonly EvmNetworkConfig[] = [],
  userEvmAssets: readonly AssetDefinitionInput[] = [],
  protocolAssets: readonly AssetDefinitionInput[] = [],
  endpointSettings?: ChainEndpointSettings,
  nearPortfolioOptions: Readonly<{
    detectedAssets?: readonly AssetDefinitionInput[]
    resolvePrivateExecutionAddress?: (chainAccount: ChainAccount) => Promise<string | null>
  }> = {},
  enrich: (
    model: PortfolioReadModel,
    refresh: false | 'if-stale' | true
  ) => Promise<PortfolioReadModel> = async model => model,
  schedule?: BackgroundPortfolioServiceOptions['schedule']
): BackgroundPortfolioService {
  let runtimeActive = true
  const storageRepository = new IndexedDbStorageV2Repository()
  const cacheRepository = new IndexedDbPortfolioCacheRepository()
  const chains = createBuildAddressGatedChainRegistry(
    createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
  )
  const assets = createNearSupplementalAssetRegistry(
    createAssetRegistry(
      chains,
      filterAssetDefinitionsForChains(
        [
          ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, customEvmNetworks),
          ...userEvmAssets,
          ...protocolAssets,
          ...(nearPortfolioOptions.detectedAssets ?? [])
        ],
        chains
      )
    ),
    chains
  )
  const isNetworkEnabled = (
    scope: { readonly keyDomainId: string; readonly accountId: string },
    family: Parameters<typeof isStoredAccountNetworkEnabled>[3],
    chainId: string
  ) =>
    Boolean(
      scope.accountId &&
      scope.keyDomainId &&
      chains.get(parseChainId(chainId).id)?.family === family
    ) &&
    isStoredAccountNetworkEnabled(
      scope.keyDomainId,
      scope.accountId,
      DEFAULT_NETWORK,
      family,
      chainId
    )
  const readers = registerBalanceReaders(
    createPortfolioReaderContext(
      {
        storageRepository,
        cacheRepository,
        chains,
        assets,
        isNetworkEnabled,
        canCommit: () => runtimeActive
      },
      evmNetworks,
      endpointSettings,
      nearPortfolioOptions
    )
  )
  const coordinator = new UnifiedPortfolioCoordinator({
    storageRepository,
    chains,
    assets,
    isNetworkEnabled,
    readers
  })
  let progressTimer: ReturnType<typeof setTimeout> | undefined
  return new BackgroundPortfolioService({
    schedule,
    onProgress: scope => {
      if (progressTimer) return
      progressTimer = setTimeout(() => {
        progressTimer = undefined
        void notifyBalanceChanged(scope)
      }, 150)
    },
    coordinator,
    enrich,
    readScope: async () => {
      if (!runtimeActive) return null
      const pointer = await storageRepository.getActivePointer()
      if (!pointer) return null
      const snapshot = await storageRepository.getSnapshot(pointer.generationId)
      const active = snapshot?.manifest.activeAccount
      const wallet = useWalletStore.getState()
      if (
        !runtimeActive ||
        !active ||
        snapshot?.manifest.status !== 'verified' ||
        snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint ||
        wallet.currentNetwork !== DEFAULT_NETWORK ||
        ((wallet.currentWalletId !== null || wallet.currentAccountId !== null) &&
          (active.keyDomainId !== wallet.currentWalletId ||
            active.accountId !== wallet.currentAccountId))
      )
        return null
      return {
        network: DEFAULT_NETWORK,
        generationId: pointer.generationId,
        keyDomainId: active.keyDomainId,
        accountId: active.accountId,
        runtimeKey: getChainEndpointRuntimeKey(endpointSettings ?? DEFAULT_CHAIN_ENDPOINT_SETTINGS)
      }
    },
    markStale: async (scope, chainIds, domain = 'chain') => {
      if (!runtimeActive || scope.network !== DEFAULT_NETWORK) return
      await withUndeletedWalletAccountMetadata(
        scope.keyDomainId,
        scope.accountId,
        scope.network,
        async () => {
          const pointer = await storageRepository.getActivePointer()
          if (!pointer || !runtimeActive) return
          const snapshot = await storageRepository.getSnapshot(pointer.generationId)
          if (
            !snapshot?.chainAccounts.some(
              account =>
                account.scope.keyDomainId === scope.keyDomainId &&
                account.scope.accountId === scope.accountId
            )
          )
            return
          const persistedScope = {
            network: scope.network,
            generationId: pointer.generationId,
            keyDomainId: parseKeyDomainId(scope.keyDomainId),
            accountId: parseAccountId(scope.accountId)
          }
          const persistedChainIds = []
          for (const id of chainIds) {
            const invalidate = domain === 'chain' && coordinator.readerFor(id)?.invalidateLocal
            if (invalidate) await invalidate(persistedScope)
            else persistedChainIds.push(id)
          }
          await cacheRepository.markInvalidated(persistedScope, persistedChainIds, domain)
          if (domain === 'chain') {
            await cacheRepository.markStaleByAccountScope(
              { keyDomainId: persistedScope.keyDomainId, accountId: persistedScope.accountId },
              persistedChainIds,
              Date.now(),
              pointer.generationId
            )
          }
        }
      )
    },
    readInvalidations: scope =>
      cacheRepository.listInvalidated({
        network: scope.network,
        generationId: scope.generationId,
        keyDomainId: parseKeyDomainId(scope.keyDomainId),
        accountId: parseAccountId(scope.accountId)
      }),
    acknowledgeInvalidations: async (scope, markers) => {
      await cacheRepository.acknowledgeInvalidated(
        {
          network: scope.network,
          generationId: scope.generationId,
          keyDomainId: parseKeyDomainId(scope.keyDomainId),
          accountId: parseAccountId(scope.accountId)
        },
        markers
      )
    },
    onUpdated: model => {
      clearTimeout(progressTimer)
      progressTimer = undefined
      void notifyBalanceChanged(model.scope)
    },
    onDispose: () => {
      clearTimeout(progressTimer)
      runtimeActive = false
    }
  })
}
