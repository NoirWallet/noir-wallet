import type { EvmNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  createAssetRegistry,
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  filterAssetDefinitionsForChains,
  getBundledInitialProductAssetDefinitions,
  getZcashChainId,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import { createChainAdapters, registerBalanceReaders } from '@/infrastructure/chains/chain-adapters'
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
import { formatLogError, logger } from '@/lib/logger'
import {
  createEvmBalanceRpc,
  createNearBalanceSource,
  createSolanaBalanceSource
} from '@/services/balance/rpc-sources'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore } from '@/store/wallet-store'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { createBackgroundBitcoinPortfolioCoordinator } from '../chains/bitcoin/bitcoin-transfer'
import { accountIdentityReaders } from '../account/account-networks'
import { markWalletNeedsCatchUp } from '../transactions/tx-sync'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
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
  const adapters = createChainAdapters(DEFAULT_NETWORK, chains)
  const isNetworkEnabled = (
    scope: { readonly keyDomainId: string; readonly accountId: string },
    family: Parameters<typeof isStoredAccountNetworkEnabled>[3],
    chainId: string
  ) =>
    Boolean(adapters.resolve({ ...scope, network: DEFAULT_NETWORK, chainId }, family)) &&
    isStoredAccountNetworkEnabled(
      scope.keyDomainId,
      scope.accountId,
      DEFAULT_NETWORK,
      family,
      chainId
    )
  const readers = registerBalanceReaders(adapters, {
    common: {
      storageRepository,
      cacheRepository,
      chains,
      assets,
      isNetworkEnabled,
      canCommit: () => runtimeActive
    },
    evmNetworks,
    evmRpc: (config, chainId) => createEvmBalanceRpc(DEFAULT_NETWORK, config, chainId),
    identityReaders: accountIdentityReaders,
    bitcoin: () => ({
      portfolio: createBackgroundBitcoinPortfolioCoordinator(),
      onError: error => {
        const { currentWalletId, currentAccountId } = useWalletStore.getState()
        logger.warn(
          `Bitcoin portfolio refresh failed: ${formatLogError(error)}`,
          currentWalletId ?? undefined,
          currentAccountId ?? undefined
        )
      },
      onSettled: source => {
        if (source) void notifyBalanceChanged(source.chainAccount.scope, 'bitcoin')
      }
    }),
    sources: {
      solana: () => createSolanaBalanceSource(DEFAULT_NETWORK, endpointSettings),
      near: () => createNearBalanceSource(DEFAULT_NETWORK, endpointSettings, nearPortfolioOptions)
    },
    zcash: scope => {
      const wallet = useWalletStore.getState()
      if (
        wallet.currentWalletId !== scope.keyDomainId ||
        wallet.currentAccountId !== scope.accountId ||
        wallet.currentNetwork !== DEFAULT_NETWORK
      ) {
        return { balance: null, status: 'loading', updatedAt: 0 }
      }
      const accountData = useAccountDataStore.getState()
      const balance = accountData.getBalance(DEFAULT_NETWORK, scope.keyDomainId, scope.accountId)
      const sync = accountData.getWalletSyncState(DEFAULT_NETWORK, scope.keyDomainId)
      const updatedAt = sync.lastSyncTime ?? 0
      if (sync.syncReason === 'network_error') {
        return { balance, status: 'error', errorCode: 'network-unavailable', updatedAt }
      }
      if (sync.syncReason === 'sync_stall') {
        return { balance, status: 'error', errorCode: 'unknown', updatedAt }
      }
      if (sync.isSyncing || sync.lastSyncTime === null || balance === null) {
        return { balance, status: 'loading', updatedAt }
      }
      return { balance, status: 'ready', updatedAt }
    }
  })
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
      const zcashChainId = getZcashChainId(scope.network)
      const needsZcashCatchUp = domain === 'chain' && chainIds.includes(zcashChainId)
      const persistedChainIds =
        domain === 'chain' ? chainIds.filter(id => id !== zcashChainId) : chainIds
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
          if (needsZcashCatchUp) {
            await markWalletNeedsCatchUp(scope.keyDomainId, scope.accountId)
            backgroundZcashWalletRuntime.requestSync()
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
