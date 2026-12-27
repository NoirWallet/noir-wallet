import {
  createBackgroundAssetMarketHistoryService,
  createBackgroundAssetPriceService
} from '@/services/market/sources'
import type { OneClickAssetPriceServiceOptions } from '@/services/market/one-click-asset-price-service'
import { ChromeMarketHistoryCacheRepository } from '@/store/price/chrome-market-history-cache'
import type { AssetPriceStoreOptions } from '@/store/price/background'
import type { Network } from '@/types'

export function createAssetPriceRuntime(
  network: Network,
  readCatalog?: OneClickAssetPriceServiceOptions['readCatalog']
): AssetPriceStoreOptions['createRuntime'] {
  return (configuration, scope, poolCache, isCurrent, readBatch) => {
    const { userEvmAssets, protocolAssets, protocolPriceMappings, customEvmNetworks } =
      configuration
    return {
      prices: createBackgroundAssetPriceService(
        network,
        scope,
        poolCache,
        userEvmAssets,
        protocolAssets,
        protocolPriceMappings,
        readCatalog,
        readBatch
      ),
      history: createBackgroundAssetMarketHistoryService(
        network,
        new ChromeMarketHistoryCacheRepository(isCurrent),
        userEvmAssets,
        protocolAssets,
        protocolPriceMappings,
        customEvmNetworks
      )
    }
  }
}
