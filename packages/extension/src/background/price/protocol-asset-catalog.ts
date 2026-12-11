import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  readBackgroundRheaSwapCatalog,
  getCachedBackgroundRheaSwapTokens
} from '@/services/swap/dispatch'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/services/swap/providers/rhea/model'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { IntentsProtocolAssetPriceMapping } from '@/services/clients/near-intents/types'
import {
  resolveManagedNearIntentsAssets,
  createIntentsWalletAssetCatalog,
  resolveIntentsWalletAsset
} from '@/services/clients/near-intents/assets'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'

export interface ProtocolAssetCatalogSnapshot {
  readonly assets: readonly AssetDefinitionInput[]
  readonly tokens: readonly NearIntentsToken[]
  readonly assetIds: readonly string[]
  readonly priceMappings: readonly IntentsProtocolAssetPriceMapping[]
  readonly key: string
}

interface Dependencies {
  readonly balanceStore: import('@/store/balance/background').BalanceStore
  readonly areNearOperationsEnabled: () => boolean
  readonly areSolanaOperationsEnabled: () => boolean
  readonly bitcoinFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').BitcoinFeatureRuntimePolicy
  readonly evmFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').EvmFeatureRuntimePolicy
  readonly multichainRuntime: import('@/background/network/shared/multichain-runtime').BackgroundMultichainRuntime
  readonly refreshAssetPrices: (
    assetId?: string
  ) => Promise<import('@/core/prices/asset-price').AssetPriceReadModel | null>
  readonly refreshDetectedEvmAssetsForActiveAccount: (
    scope: import('@/core/portfolio/portfolio-types').PortfolioScope,
    force?: boolean
  ) => Promise<void>
  readonly readCachedTokens?: () => readonly NearIntentsToken[]
  readonly loadTokens?: (chainIds: readonly number[]) => Promise<void>
}

function catalogKey(fullCatalog: readonly NearIntentsToken[]): string {
  return JSON.stringify(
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
}

export function createProtocolAssetCatalog(deps: Dependencies) {
  let tokens: readonly NearIntentsToken[] = Object.freeze([])
  let assets: readonly AssetDefinitionInput[] = Object.freeze([])
  let assetIds: readonly string[] = Object.freeze([])
  let priceMappings: readonly IntentsProtocolAssetPriceMapping[] = Object.freeze([])
  let key = ''
  let refreshInFlight: Promise<void> | null = null

  function readSnapshot(): ProtocolAssetCatalogSnapshot {
    return { assets, tokens, assetIds, priceMappings, key }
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

  async function refreshMultichainRuntimeForUserAssets(
    cancelAwaitingApprovals = true,
    chainIds?: readonly string[]
  ): Promise<void> {
    await deps.multichainRuntime.scheduleReload(undefined, true, cancelAwaitingApprovals)
    await deps.balanceStore.refreshActive(chainIds).catch(error => {
      console.warn('[User EVM Assets] Portfolio refresh after catalog change failed', error)
    })
  }

  async function applyCatalog(fullCatalog: readonly NearIntentsToken[], force: boolean) {
    if (fullCatalog.length === 0) throw new Error('Intents token catalog is unavailable')
    const nextKey = catalogKey(fullCatalog)
    if (!force && nextKey === key) return
    const walletTokens = fullCatalog.filter(token =>
      resolveIntentsWalletAsset(token, DEFAULT_NETWORK)
    )
    const next =
      walletTokens.length > 0
        ? createIntentsWalletAssetCatalog(walletTokens, DEFAULT_NETWORK)
        : null
    const previous = readSnapshot()
    tokens = fullCatalog
    assets = next?.definitions ?? Object.freeze([])
    assetIds = Object.freeze(next?.preferences.map(preference => preference.assetId) ?? [])
    priceMappings = next?.priceMappings ?? Object.freeze([])
    try {
      if (next) {
        await deps.multichainRuntime.tokenVisibility?.synchronizeProtocolDefaults(next.preferences)
      }
      await refreshMultichainRuntimeForUserAssets(false)
    } catch (error) {
      tokens = previous.tokens
      assets = previous.assets
      assetIds = previous.assetIds
      priceMappings = previous.priceMappings
      key = previous.key
      throw error
    }
    key = nextKey
    void deps.refreshAssetPrices().catch(error => {
      console.warn(
        '[Intents assets] Market data refresh after catalog change failed:',
        error instanceof Error ? error.message : 'Unknown error'
      )
    })
    const model = await deps.balanceStore.readCachedActive()
    if (model) {
      void deps.refreshDetectedEvmAssetsForActiveAccount(model.scope).catch(() => {})
      void notifyBalanceChanged(model.scope)
    }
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
    if (refreshInFlight) return refreshInFlight
    const operation = (async () => {
      const input = { direction: 'from' as const, tokenListChainIds: getPortfolioSwapChainIds() }
      if (input.tokenListChainIds.length === 0) return
      const cached = (deps.readCachedTokens ?? getCachedBackgroundRheaSwapTokens)()
      if (cached.length > 0) await applyCatalog(cached, force)
      if (deps.loadTokens) await deps.loadTokens(input.tokenListChainIds)
      else await readBackgroundRheaSwapCatalog(input)
      const refreshed = (deps.readCachedTokens ?? getCachedBackgroundRheaSwapTokens)()
      if (refreshed.length > 0 && refreshed !== cached) await applyCatalog(refreshed, force)
    })()
    refreshInFlight = operation
    void operation.then(
      () => {
        if (refreshInFlight === operation) refreshInFlight = null
      },
      () => {
        if (refreshInFlight === operation) refreshInFlight = null
      }
    )
    return operation
  }

  async function revealSettledSwapDestinationAsset(assetId: string): Promise<void> {
    await refreshIntentsProtocolAssets()
    const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
    const asset = resolveManagedNearIntentsAssets(tokens, DEFAULT_NETWORK, networks).find(
      candidate => candidate.assetId === assetId
    )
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

  return {
    readSnapshot,
    getStartupSwapChainIds,
    refreshMultichainRuntimeForUserAssets,
    refreshIntentsProtocolAssets,
    revealSettledSwapDestinationAsset
  }
}
