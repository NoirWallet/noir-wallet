import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialSession } from '@/background/wallet/credentials/credential-session'
import { BalanceStore } from '@/store/balance/background'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { observePortfolioBalances } from '@/background/analytics/observations'
import { getCachedBackgroundRheaSwapTokens } from '@/services/swap/background/rhea'
import { type TokenDisplayPolicy, type PortfolioScope } from '@/core/portfolio'
import { createBackgroundAssetPriceStore } from '@/store/price/background'
import { resolveSwapTokenAssetIds } from '@/services/clients/near-intents/assets'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'
import { MAINNET_STARTER_PORTFOLIO_ASSET_IDS } from '@/core/chains/registry/product-chain-definitions'
import { DedupPromise } from '@/lib/async-utils'

interface Dependencies {
  readonly assetPriceStore: Promise<import('@/store/price/background').AssetPriceStore>
  readonly balanceStore: import('@/store/balance/background').BalanceStore
  readonly bitcoinFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').BitcoinFeatureRuntimePolicy
  intentsProtocolAssets: readonly import('@/core/chains/registry/asset-registry').AssetDefinitionInput[]
  readonly multichainRuntime: import('@/background/network/multichain-runtime').BackgroundMultichainRuntime
  readonly multichainStartupReady: Promise<void>
  networkRestartRequired: boolean
  readonly readAssetPrices: () => Promise<import('@/core/prices/asset-price').AssetPriceReadModel>
  readonly refreshMultichainRuntimeForUserAssets: (
    cancelAwaitingApprovals?: boolean,
    chainIds?: readonly string[]
  ) => Promise<void>
  readonly runtimeNetworkReady: Promise<import('@/types/wallet').Network>
  readonly walletSessionLifecycle: import('@/background/wallet/session-lifecycle').WalletSessionLifecycle
}

export function createBackgroundPortfolioRuntime(deps: Dependencies) {
  let tokenDiscoveryRefreshes: Map<string, import('@/lib/async-utils').DedupPromise<void>>

  function createBalanceStore() {
    const balanceStore = new BalanceStore({
      bitcoinAddressBalancesEnabled: deps.bitcoinFeatureRuntimePolicy.newOperationsEnabled,
      ready: () => deps.multichainStartupReady,
      hasUnlockSession: () =>
        deps.networkRestartRequired || deps.walletSessionLifecycle.isLockCleanupPending
          ? Promise.resolve(false)
          : credentialSession.hasUnlockSession(),
      readConfidentialSource: () => deps.multichainRuntime.confidentialFundingCoordinator,
      readTokenDisplayPolicy,
      readAssetInventory: model => ({
        userAssets: deps.multichainRuntime.userEvmAssetRecords,
        detectedAssets: deps.multichainRuntime.detectedEvmAssetRecords,
        protocolAssets: Object.freeze([
          ...deps.intentsProtocolAssets,
          ...(deps.multichainRuntime.confidentialFundingCoordinator?.getPortfolioAssetDefinitions(
            model
          ) ?? [])
        ])
      }),
      discoverTokens: refreshDetectedEvmAssetsForActiveAccount,
      observe: model => {
        void deps.assetPriceStore.then(store => store.onPortfolioChanged()).catch(() => {})
        void deps
          .readAssetPrices()
          .then(prices => observePortfolioBalances(model, prices))
          .catch(() => {})
      }
    })
    return balanceStore
  }

  function createAssetPriceStore() {
    const assetPriceStore = deps.runtimeNetworkReady.then(network =>
      createBackgroundAssetPriceStore(network, () => deps.balanceStore.readCachedActive())
    )
    return assetPriceStore
  }

  function refreshAssetPrices(assetId?: string) {
    return deps.assetPriceStore.then(store => store.refresh(assetId))
  }

  async function readTokenDisplayPolicy(): Promise<TokenDisplayPolicy> {
    const overrides = await deps.multichainRuntime.tokenVisibility
      ?.readUserOverrides()
      .catch(() => undefined)
    const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
    return {
      allowedAssetIds: resolveSwapTokenAssetIds(
        getCachedBackgroundRheaSwapTokens(),
        DEFAULT_NETWORK,
        networks
      ),
      visibleAssetIds: new Set([
        ...(overrides?.visibleAssetIds ?? []),
        ...(DEFAULT_NETWORK === 'mainnet' ? MAINNET_STARTER_PORTFOLIO_ASSET_IDS : []),
        ...deps.multichainRuntime.userEvmAssetRecords.flatMap(record =>
          record.source === 'user-added' ? [record.assetId] : []
        ),
        ...(DEFAULT_NETWORK === 'testnet'
          ? [
              ...deps.multichainRuntime.userEvmAssetRecords.map(record => record.assetId),
              ...deps.multichainRuntime.detectedEvmAssetRecords.map(record => record.assetId),
              ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK)
                .filter(asset => asset.kind === 'token')
                .map(asset => `${asset.chainId}/${asset.namespace}:${asset.reference}`)
            ]
          : [])
      ]),
      hiddenAssetIds: new Set(overrides?.hiddenAssetIds ?? [])
    }
  }

  function initializeTokenDiscovery() {
    tokenDiscoveryRefreshes = new Map<string, DedupPromise<void>>()
  }

  async function refreshDetectedEvmAssetsForActiveAccount(
    scope: PortfolioScope,
    force = false
  ): Promise<void> {
    const coordinator = deps.multichainRuntime.detectedEvmAssetCoordinator
    if (!coordinator) return
    const active =
      await deps.multichainRuntime.additionalReceiveTargetsCoordinator.readActive(scope)
    if (!active || coordinator !== deps.multichainRuntime.detectedEvmAssetCoordinator) return
    const byAddress = new Map<string, Set<string>>()
    for (const target of active.targets) {
      if (target.kind !== 'evm') continue
      const key = target.address.toLowerCase()
      const chainIds = byAddress.get(key) ?? new Set<string>()
      chainIds.add(target.chainId)
      byAddress.set(key, chainIds)
    }
    const key = JSON.stringify([active.generationId, active.keyDomainId, active.accountId])
    const refresh = tokenDiscoveryRefreshes.get(key) ?? new DedupPromise<void>()
    tokenDiscoveryRefreshes.set(key, refresh)
    try {
      await refresh.run(async () => {
        const changed = await coordinator.refresh(
          [...byAddress].map(([address, chainIds]) =>
            Object.freeze({ address, chainIds: Object.freeze([...chainIds]) })
          ),
          { force }
        )
        if (!changed) return
        await deps.refreshMultichainRuntimeForUserAssets(false)
        const model = await deps.balanceStore.readCachedActive()
        if (!model) return
        await notifyBalanceChanged(model.scope)
      })
    } finally {
      if (!refresh.isPending && tokenDiscoveryRefreshes.get(key) === refresh) {
        tokenDiscoveryRefreshes.delete(key)
      }
    }
  }

  return {
    readTokenDisplayPolicy,
    refreshAssetPrices,
    refreshDetectedEvmAssetsForActiveAccount,
    createBalanceStore,
    createAssetPriceStore,
    initializeTokenDiscovery
  }
}
