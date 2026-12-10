import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  readBackgroundRheaSwapCatalog,
  getCachedBackgroundRheaSwapTokens
} from '@/services/swap/background/rhea'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/services/swap/providers/rhea/model'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import {
  resolveManagedNearIntentsAssets,
  createIntentsWalletAssetCatalog,
  resolveIntentsWalletAsset
} from '@/services/clients/near-intents/assets'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'

interface Dependencies {
  readonly balanceStore: import('@/store/balance/background').BalanceStore
  readonly areNearOperationsEnabled: () => boolean
  readonly areSolanaOperationsEnabled: () => boolean
  readonly bitcoinFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').BitcoinFeatureRuntimePolicy
  readonly evmFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').EvmFeatureRuntimePolicy
  intentsFullCatalogTokens: readonly import('@/core/portfolio/swap-catalog-token').SwapCatalogToken[]
  intentsProtocolAssetIds: readonly string[]
  intentsProtocolAssets: readonly import('@/core/chains/registry/asset-registry').AssetDefinitionInput[]
  intentsProtocolCatalogKey: string
  intentsProtocolPriceMappings: readonly import('@/services/clients/near-intents/types/wallet-asset').IntentsProtocolAssetPriceMapping[]
  readonly multichainRuntime: import('@/background/network/multichain-runtime').BackgroundMultichainRuntime
  networkRestartRequired: boolean
  readonly readActiveWalletScope: () => Promise<{
    network: import('@/types/wallet').Network
    keyDomainId: import('@/core/keyring/domain/key-domain').KeyDomainId
    accountId: import('@/core/accounts/domain/account').AccountId
  } | null>
  readonly refreshAssetPrices: (
    assetId?: string
  ) => Promise<import('@/core/prices/asset-price').AssetPriceReadModel | null>
  readonly refreshDetectedEvmAssetsForActiveAccount: (
    scope: import('@/core/portfolio/portfolio-types').PortfolioScope,
    force?: boolean
  ) => Promise<void>
}

export function createBackgroundSwapRuntime(deps: Dependencies) {
  let intentsProtocolAssetRefresh: Promise<void> | null = null

  async function readDirectoryNearPrivateExecutionAddress(
    keyDomainId: string,
    accountId: string,
    chainId: string
  ): Promise<string | null> {
    try {
      const catalog = await deps.multichainRuntime.accountNetworksCoordinator.readCatalog({
        deriveMissingAddresses: true
      })
      const address = catalog?.accounts
        .find(item => item.walletId === keyDomainId && item.accountId === accountId)
        ?.networks.find(network => network.chainId === chainId)?.privateExecutionAddress
      return typeof address === 'string' && /^[0-9a-f]{64}$/.test(address) ? address : null
    } catch {
      return null
    }
  }

  async function resolvePrivateWithdrawRefundAddress(scope: {
    readonly walletId: string
    readonly accountId: string
  }) {
    if (!deps.multichainRuntime.confidentialFundingCoordinator)
      throw new Error('Shield refund account is unavailable')
    return deps.multichainRuntime.confidentialFundingCoordinator.resolveShieldAccountAddress({
      keyDomainId: scope.walletId,
      accountId: scope.accountId
    })
  }

  function getPortfolioSwapChainIds(): readonly number[] {
    const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
    return RHEA_SWAP_CHAIN_CATALOG.filter(
      chain =>
        (chain.walletFamily === 'evm' &&
          deps.evmFeatureRuntimePolicy.newOperationsEnabled &&
          networks.some(network => network.chainId === `eip155:${chain.apiChainId}`)) ||
        (chain.walletFamily === 'solana' && deps.areSolanaOperationsEnabled()) ||
        (chain.walletFamily === 'near' && deps.areNearOperationsEnabled())
    ).map(chain => chain.tokenListChainId)
  }

  function getStartupSwapChainIds(): readonly number[] {
    const enabled = new Set(getPortfolioSwapChainIds())
    for (const chain of RHEA_SWAP_CHAIN_CATALOG) {
      if (
        chain.walletFamily === 'zcash' ||
        (chain.walletFamily === 'bitcoin' && deps.bitcoinFeatureRuntimePolicy.newOperationsEnabled)
      ) {
        enabled.add(chain.tokenListChainId)
      }
    }
    return [...enabled]
  }

  function refreshIntentsProtocolAssets(force = false): Promise<void> {
    if (
      DEFAULT_NETWORK !== 'mainnet' ||
      (!deps.areSolanaOperationsEnabled() &&
        !deps.areNearOperationsEnabled() &&
        !deps.evmFeatureRuntimePolicy.newOperationsEnabled)
    ) {
      return Promise.resolve()
    }
    if (intentsProtocolAssetRefresh) return intentsProtocolAssetRefresh

    const applyCatalog = async (fullCatalog: readonly NearIntentsToken[]) => {
      if (fullCatalog.length === 0) throw new Error('Intents token catalog is unavailable')
      if (!force && fullCatalog === deps.intentsFullCatalogTokens && deps.intentsProtocolCatalogKey)
        return
      const key = JSON.stringify(
        fullCatalog.map(token => [
          token.assetId,
          token.symbol,
          token.blockchain,
          token.contractAddress,
          token.decimals,
          token.icon,
          token.coingeckoIcon,
          token.coingeckoId
        ])
      )
      deps.intentsFullCatalogTokens = fullCatalog
      if (key === deps.intentsProtocolCatalogKey && !force) return
      const walletTokens = fullCatalog.filter(token =>
        resolveIntentsWalletAsset(token, DEFAULT_NETWORK)
      )
      if (walletTokens.length > 0) {
        const catalog = createIntentsWalletAssetCatalog(walletTokens, DEFAULT_NETWORK)
        deps.intentsProtocolAssets = catalog.definitions
        deps.intentsProtocolAssetIds = Object.freeze(
          catalog.preferences.map(preference => preference.assetId)
        )
        deps.intentsProtocolPriceMappings = catalog.priceMappings
        await deps.multichainRuntime.tokenVisibility?.synchronizeProtocolDefaults(
          catalog.preferences
        )
      } else {
        deps.intentsProtocolAssets = Object.freeze([])
        deps.intentsProtocolAssetIds = Object.freeze([])
        deps.intentsProtocolPriceMappings = Object.freeze([])
      }
      await refreshMultichainRuntimeForUserAssets(false)
      void deps.refreshAssetPrices().catch(error => {
        console.warn(
          '[Intents assets] Market data refresh after catalog change failed:',
          error instanceof Error ? error.message : 'Unknown error'
        )
      })
      deps.intentsProtocolCatalogKey = key
      const model = await deps.balanceStore.readCachedActive()
      if (model) {
        void deps.refreshDetectedEvmAssetsForActiveAccount(model.scope).catch(() => {})
        void notifyBalanceChanged(model.scope)
      }
    }
    const operation = (async () => {
      const input = { direction: 'from' as const, tokenListChainIds: getPortfolioSwapChainIds() }
      if (input.tokenListChainIds.length === 0) return
      const cached = getCachedBackgroundRheaSwapTokens()
      if (cached.length > 0) await applyCatalog(cached)
      await readBackgroundRheaSwapCatalog(input)
      const refreshed = getCachedBackgroundRheaSwapTokens()
      if (refreshed.length > 0 && refreshed !== cached) await applyCatalog(refreshed)
    })()
    intentsProtocolAssetRefresh = operation
    void operation.then(
      () => {
        if (intentsProtocolAssetRefresh === operation) intentsProtocolAssetRefresh = null
      },
      () => {
        if (intentsProtocolAssetRefresh === operation) intentsProtocolAssetRefresh = null
      }
    )
    return operation
  }

  async function revealSettledSwapDestinationAsset(assetId: string): Promise<void> {
    await refreshIntentsProtocolAssets()
    const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
    const asset = resolveManagedNearIntentsAssets(
      deps.intentsFullCatalogTokens,
      DEFAULT_NETWORK,
      networks
    ).find(candidate => candidate.assetId === assetId)
    if (!asset) return
    const bundledEvmAsset =
      asset.management === 'evm' &&
      getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK).some(
        candidate =>
          candidate.chainId === asset.chainId &&
          candidate.namespace === 'erc20' &&
          candidate.reference.toLowerCase() === asset.reference.toLowerCase()
      )
    if (
      asset.management === 'evm' &&
      !bundledEvmAsset &&
      !deps.multichainRuntime.userEvmAssetRecords.some(record => record.assetId === assetId)
    ) {
      const coordinator = deps.multichainRuntime.userEvmAssetCoordinator
      if (!coordinator) return
      await coordinator.ensure({
        chainId: asset.chainId,
        contractAddress: asset.reference,
        expectedDecimals: asset.decimals,
        ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
      })
      await refreshMultichainRuntimeForUserAssets(false, [asset.chainId])
    }
    await deps.multichainRuntime.tokenVisibility?.revealUserSelectedAsset(asset.assetId)
  }

  async function refreshMultichainRuntimeForUserAssets(
    cancelAwaitingApprovals = true,
    chainIds?: readonly string[]
  ): Promise<void> {
    await deps.multichainRuntime.scheduleReload(undefined, true, cancelAwaitingApprovals)
    await deps.balanceStore.refreshActive(chainIds).catch(error => {
      console.warn('[User EVM Assets] Portfolio refresh after catalog change failed', error)
    })
  }

  return {
    resolvePrivateWithdrawRefundAddress,
    revealSettledSwapDestinationAsset,
    readDirectoryNearPrivateExecutionAddress,
    refreshMultichainRuntimeForUserAssets,
    getStartupSwapChainIds,
    refreshIntentsProtocolAssets
  }
}
