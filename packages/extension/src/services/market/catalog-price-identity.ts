import { resolveIntentsWalletAsset } from '@/services/clients/near-intents/assets'
import type { Network } from '@/types'
import { resolveRheaSwapCanonicalAssetId } from '@/services/clients/near-intents/assets/protocol-identity'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import {
  catalogPriceAssetId,
  findAssetPrice,
  type AssetPriceReadModel
} from '@/core/prices/asset-price'

export function resolveCatalogPriceAssetId(
  token: NearIntentsToken,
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
  token: NearIntentsToken,
  network: Network,
  provider: 'rhea' | 'confidential' = 'rhea'
) {
  return findAssetPrice(prices, resolveCatalogPriceAssetId(token, network, provider))
}
