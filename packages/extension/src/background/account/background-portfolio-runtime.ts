import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { BalanceStore } from '@/store/balance/background'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { observePortfolioBalances } from '@/background/platform/analytics/observations'
import { getCachedBackgroundRheaSwapTokens } from '@/services/swap/dispatch'
import { type TokenDisplayPolicy, type PortfolioScope } from '@/core/portfolio'
import { resolveSwapTokenAssetIds } from '@/services/clients/near-intents/assets'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'
import { MAINNET_STARTER_PORTFOLIO_ASSET_IDS } from '@/core/chains/registry/product-chain-definitions'
import { DedupPromise } from '@/lib/async-utils'
import { createMarketAssetPriceStore } from '@/background/price/asset-price'
import { setObservationPriceReader } from '@/background/platform/analytics/observations'
import { createPortfolioMessageHandlers } from '@/background/account/portfolio-messages'
import { createMarketMessageHandlers } from '@/background/price/messages'
import { bitcoinFeatureRuntimePolicy } from '@/background/network/shared/chain-feature-runtime'
import {
  initializeWalletBalanceSync,
  handleWalletBalanceSyncAlarm
} from '@/background/network/zcash/balance-sync-runtime'
import { ASSET_PRICE_ALARM } from '@/core/prices/asset-price-channel'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'
import type { BackgroundRuntimeDependencies } from '@/background/background-context'

export function createBackgroundPortfolioRuntime(deps: BackgroundRuntimeDependencies) {
  const { context, peers } = deps
  let tokenDiscoveryRefreshes: Map<string, import('@/lib/async-utils').DedupPromise<void>>
  let balanceStore: import('@/store/balance/background').BalanceStore
  let assetPriceStore: Promise<import('@/store/price/background').AssetPriceStore>

  function readAssetPrices() {
    return assetPriceStore.then(store => store.readCached())
  }

  function createBalanceStore() {
    balanceStore = new BalanceStore({
      bitcoinAddressBalancesEnabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled,
      ready: () => context.multichainStartupReady,
      hasUnlockSession: () =>
        context.restart.isRequired() || context.walletSessionLifecycle.isLockCleanupPending
          ? Promise.resolve(false)
          : credentialSession.hasUnlockSession(),
      readConfidentialSource: () => context.multichainRuntime.confidentialFundingCoordinator,
      readTokenDisplayPolicy,
      readAssetInventory: model => ({
        userAssets: context.multichainRuntime.userEvmAssetRecords,
        detectedAssets: context.multichainRuntime.detectedEvmAssetRecords,
        protocolAssets: Object.freeze([
          ...peers().swap.readSnapshot().assets,
          ...(context.multichainRuntime.confidentialFundingCoordinator?.getPortfolioAssetDefinitions(
            model
          ) ?? [])
        ])
      }),
      discoverTokens: refreshDetectedEvmAssetsForActiveAccount,
      observe: model => {
        void assetPriceStore.then(store => store.onPortfolioChanged()).catch(() => {})
        void readAssetPrices()
          .then(prices => observePortfolioBalances(model, prices))
          .catch(() => {})
      }
    })
    context.provideBalanceStore(balanceStore)
    return balanceStore
  }

  function createAssetPriceStore() {
    assetPriceStore = createMarketAssetPriceStore(context.runtimeNetworkReady, () =>
      balanceStore.readCachedActive()
    )
    setObservationPriceReader(readAssetPrices)
    return assetPriceStore
  }

  function refreshAssetPrices(assetId?: string) {
    return assetPriceStore.then(store => store.refresh(assetId))
  }

  async function readTokenDisplayPolicy(): Promise<TokenDisplayPolicy> {
    const overrides = await context.multichainRuntime.tokenVisibility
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
        ...context.multichainRuntime.userEvmAssetRecords.flatMap(record =>
          record.source === 'user-added' ? [record.assetId] : []
        ),
        ...(DEFAULT_NETWORK === 'testnet'
          ? [
              ...context.multichainRuntime.userEvmAssetRecords.map(record => record.assetId),
              ...context.multichainRuntime.detectedEvmAssetRecords.map(record => record.assetId),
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
    const coordinator = context.multichainRuntime.detectedEvmAssetCoordinator
    if (!coordinator) return
    const active =
      await context.multichainRuntime.additionalReceiveTargetsCoordinator.readActive(scope)
    if (!active || coordinator !== context.multichainRuntime.detectedEvmAssetCoordinator) return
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
        await peers().swap.refreshMultichainRuntimeForUserAssets(false)
        const model = await context.balanceStore.readCachedActive()
        if (!model) return
        await notifyBalanceChanged(model.scope)
      })
    } finally {
      if (!refresh.isPending && tokenDiscoveryRefreshes.get(key) === refresh) {
        tokenDiscoveryRefreshes.delete(key)
      }
    }
  }

  function createMessageHandlers(): BackgroundMessageGroups {
    return {
      parsed: [
        publishRuntimeHandlers(
          createPortfolioMessageHandlers({
            balanceStore,
            getEvmCoordinator: () => context.multichainRuntime.evmPortfolioConformanceCoordinator,
            getIntentsProtocolAssetIds: () => peers().swap.readSnapshot().assetIds,
            multichainRuntime: context.multichainRuntime,
            readTokenDisplayPolicy,
            refreshAssetPrices,
            refreshMultichainRuntimeForUserAssets:
              peers().swap.refreshMultichainRuntimeForUserAssets
          })
        ),
        publishRuntimeHandlers(
          createMarketMessageHandlers({
            assetPriceStore,
            refreshAssetPrices,
            runtimeNetworkReady: context.runtimeNetworkReady
          })
        )
      ],
      handlerValidated: []
    }
  }

  function initialize() {
    createBalanceStore()
    createAssetPriceStore()
    initializeTokenDiscovery()
    initializeWalletBalanceSync()
  }

  function handleEarlyAlarm(name: string): boolean {
    if (balanceStore.onAlarm(name)) return true
    if (name !== ASSET_PRICE_ALARM) return false
    void assetPriceStore.then(store => store.onAlarm()).catch(() => {})
    return true
  }

  function handleAlarm(name: string): boolean {
    handleWalletBalanceSyncAlarm(name)
    return false
  }

  return {
    readTokenDisplayPolicy,
    refreshAssetPrices,
    readAssetPrices,
    refreshDetectedEvmAssetsForActiveAccount,
    initialize,
    handleEarlyAlarm,
    handleAlarm,
    createMessageHandlers,
    get assetPriceStore() {
      return assetPriceStore
    }
  }
}
