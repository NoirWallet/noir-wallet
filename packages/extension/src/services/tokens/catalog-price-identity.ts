import type { Network } from '@/types'
import { resolveRheaSwapCanonicalAssetId } from '@/core/transactions/rhea-swap-asset-identity'
import { resolveIntentsWalletAsset } from '@/services/tokens/intents-wallet-assets'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import {
  catalogPriceAssetId,
  findAssetPrice,
  type AssetPriceReadModel
} from '@/core/prices/asset-price'

export function resolveCatalogPriceAssetId(
  token: SwapToken,
  network: Network,
  provider: 'rhea' | 'confidential'
): string {
  const canonical =
    resolveRheaSwapCanonicalAssetId(token.assetId, network) ??
    resolveIntentsWalletAsset(token, network)?.assetId
  if (canonical) return canonical
  const exactId =
    provider === 'rhea' && 'rheaChainId' in token
      ? `${token.rheaChainId}:${token.assetId}`
      : token.assetId
  return catalogPriceAssetId(provider, exactId)
}

export function findCatalogPrice(
  prices: AssetPriceReadModel | null,
  token: SwapToken,
  network: Network,
  provider: 'rhea' | 'confidential' = 'rhea'
) {
  return findAssetPrice(prices, resolveCatalogPriceAssetId(token, network, provider))
}
