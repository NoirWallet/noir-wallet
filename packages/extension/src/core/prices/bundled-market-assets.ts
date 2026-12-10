import { getAssetMarketMappings } from './asset-market-identity'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '@/core/chains/registry'
import type { MarketAssetId } from './market-asset'
import { MARKET_ASSETS } from '@/config/asset-market-assets'
import type { Network } from '@/types'

const PRODUCT_NETWORKS = Object.freeze(['mainnet', 'testnet'] as const satisfies readonly Network[])
const bundledAssetIds = new Set<string>()
const bundledMarketAssetIds = new Map<string, MarketAssetId>([
  ['eip155:143/erc20:0x754704bc059f8c67012fed69bc8a327a5aafb603', MARKET_ASSETS.usdc]
])

for (const network of PRODUCT_NETWORKS) {
  const bundledAssets = createAssetRegistry(
    createInitialProductChainRegistry(network),
    getBundledInitialProductAssetDefinitions(network)
  )
  for (const entry of bundledAssets.list()) bundledAssetIds.add(entry.asset.id)
  for (const mapping of getAssetMarketMappings(network, bundledAssets)) {
    bundledMarketAssetIds.set(mapping.assetId, mapping.marketAssetId)
  }
}

export function isBundledWalletAsset(assetId: string): boolean {
  return bundledAssetIds.has(assetId)
}

export function findBundledWalletMarketAssetId(assetId: string): MarketAssetId | null {
  return bundledMarketAssetIds.get(assetId) ?? null
}
