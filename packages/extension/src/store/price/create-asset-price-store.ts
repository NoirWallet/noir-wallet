import { runtimeNetworkReady } from '@/background/bootstrap/runtime-state'
import { backgroundServices } from '@/background/bootstrap/services'
import { createBackgroundAssetPriceStore, type AssetPriceStore } from './background'

export function createAssetPriceStore(): Promise<AssetPriceStore> {
  return runtimeNetworkReady.then(network =>
    createBackgroundAssetPriceStore(network, () =>
      backgroundServices.balanceStore.readCachedActive()
    )
  )
}
