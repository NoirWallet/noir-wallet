import { AssetPriceStore } from '@/store/price/background'
import { readBatchPrices } from '@/services/market/batch-price-requests'
import { readDefiLlamaSwapPrice } from '@/services/market/defi-llama-swap-price'
import { resolveCatalogPriceAssetId } from '@/services/tokens/catalog-price-identity'
import { backgroundSwapTokenCatalog } from '../swap/swap-token-catalog'
import { runtimeNetworkReady } from '../bootstrap/runtime-state'
import { backgroundServices } from '../bootstrap/services'
import { createAssetPriceRuntime } from './asset-price-runtime'

export async function createAssetPriceStore(): Promise<AssetPriceStore> {
  const network = await runtimeNetworkReady
  const sources = {
    readPortfolio: () => backgroundServices.balanceStore.readCachedActive(),
    createRuntime: createAssetPriceRuntime(network, backgroundSwapTokenCatalog.readOneClickCatalog)
  }
  if (network !== 'mainnet') return new AssetPriceStore(network, sources)
  return new AssetPriceStore(network, {
    ...sources,
    readBatchPrices,
    readSwapPrice: readDefiLlamaSwapPrice,
    readCatalog: () =>
      backgroundSwapTokenCatalog.getCachedTokens().map(token => ({
        assetId: resolveCatalogPriceAssetId(token, network, 'confidential'),
        priceUsd: token.price,
        updatedAt: token.priceUpdatedAt
      })),
    subscribeCatalog: listener => backgroundSwapTokenCatalog.setPriceListener(listener)
  })
}
