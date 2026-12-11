import { createBackgroundAssetPriceStore } from '@/store/price/background'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { Network } from '@/types/wallet'

export function createMarketAssetPriceStore(
  runtimeNetworkReady: Promise<Network>,
  readPortfolio: () => Promise<PortfolioReadModel | null>
) {
  return runtimeNetworkReady.then(network =>
    createBackgroundAssetPriceStore(network, readPortfolio)
  )
}
