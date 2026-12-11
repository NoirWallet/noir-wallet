import type { AssetPriceReadModel } from '@/core/prices/asset-price'
import type { AssetPriceStore } from '@/store/price/background'

export interface MarketMessageHandlerDeps {
  readonly assetPriceStore: Promise<AssetPriceStore>
  readonly refreshAssetPrices: (assetId?: string) => Promise<AssetPriceReadModel | null>
  readonly runtimeNetworkReady: Promise<unknown>
}
