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
  parseChainId,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import { createWalletEvmBalanceSources } from '@/background/network/evm/evm-balance'
import { createNearSupplementalAssetRegistry } from '@/infrastructure/chains/near/near-supplemental-asset-registry'
import {
  SingleChainPortfolioCoordinator,
  UnifiedPortfolioCoordinator
} from '@/infrastructure/portfolio'
import { BackgroundPortfolioService } from '@/infrastructure/portfolio/background-portfolio-service'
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
import { createNearBalanceSource, createSolanaBalanceSource } from '@/services/balance/rpc-sources'
import { readActiveZcashBalance } from '@/background/network/zcash/zcash-balance'
import { useWalletStore } from '@/store/wallet-store'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { createBackgroundBitcoinPortfolioCoordinator } from '@/background/network/bitcoin/bitcoin-transfer'
import { markWalletNeedsCatchUp } from '@/background/network/zcash/tx-sync'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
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
  ) => Promise<PortfolioReadModel> = async model => model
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
    isStoredAccountNetworkEnabled(
      scope.keyDomainId,
      scope.accountId,
      DEFAULT_NETWORK,
      family,
      chainId
    )
  const evmPortfolios = createWalletEvmBalanceSources(evmNetworks, {
    canCommit: () => runtimeActive,
    storageRepository,
    cacheRepository,
    chains,
    assets
  })
  const bitcoinPortfolio = chains.list().some(chain => chain.family === 'bitcoin')
    ? createBackgroundBitcoinPortfolioCoordinator()
    : undefined
  const solanaSource = createSolanaBalanceSource(DEFAULT_NETWORK, endpointSettings)
  const solanaPortfolio = chains.get(parseChainId(solanaSource.chainId).id)
    ? new SingleChainPortfolioCoordinator({
        canCommit: () => runtimeActive,
        storageRepository,
        cacheRepository,
        chains,
        assets,
        ...solanaSource,
        family: 'solana',
        isNetworkEnabled
      })
    : undefined
  const nearSource = createNearBalanceSource(
    DEFAULT_NETWORK,
    endpointSettings,
    nearPortfolioOptions
  )
  const nearPortfolio = chains.get(parseChainId(nearSource.chainId).id)
    ? new SingleChainPortfolioCoordinator({
        canCommit: () => runtimeActive,
        storageRepository,
        cacheRepository,
        chains,
        assets,
        ...nearSource,
        family: 'near',
        isNetworkEnabled
      })
    : undefined

  const coordinator = new UnifiedPortfolioCoordinator({
    storageRepository,
    chains,
    assets,
    isNetworkEnabled,
    evmPortfolios,
    bitcoinPortfolio,
    solanaPortfolio,
    nearPortfolio,
    onBackgroundBitcoinRefreshError: error => {
      const { currentWalletId, currentAccountId } = useWalletStore.getState()
      logger.warn(
        `Bitcoin portfolio refresh failed: ${formatLogError(error)}`,
        currentWalletId ?? undefined,
        currentAccountId ?? undefined
      )
    },
    onBackgroundBitcoinRefreshSettled: source => {
      if (!source) return
      void notifyBalanceChanged(source.chainAccount.scope, 'bitcoin')
    },
    readZcashState: readActiveZcashBalance
  })
  return new BackgroundPortfolioService({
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
      void notifyBalanceChanged(model.scope)
    },
    onDispose: () => {
      runtimeActive = false
    }
  })
}
