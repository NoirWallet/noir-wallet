import {
  createBackgroundAssetMarketHistoryService,
  createBackgroundAssetPriceService
} from '@/services/market/sources'
import type { OneClickAssetPriceServiceOptions } from '@/services/market/one-click-asset-price-service'
import { ChromeMarketHistoryCacheRepository } from '@/store/price/chrome-market-history-cache'
import type { AssetPriceStoreOptions } from './asset-price-host'
import type { Network } from '@/types'

export function createAssetPriceRuntime(
  network: Network,
  readCatalog?: OneClickAssetPriceServiceOptions['readCatalog']
): AssetPriceStoreOptions['createRuntime'] {
  return (configuration, scope, poolCache, isCurrent, readBatch) => {
    return {
      prices: createBackgroundAssetPriceService(
        network,
        scope,
        poolCache,
        configuration,
        readCatalog,
        readBatch
      ),
      history: createBackgroundAssetMarketHistoryService(
        network,
        new ChromeMarketHistoryCacheRepository(isCurrent),
        configuration
      )
    }
  }
}
