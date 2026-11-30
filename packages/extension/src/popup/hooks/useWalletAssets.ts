import { useEffect, useState } from 'react'
import { assetPriceClient } from '@/store/price'
import { useWalletStore } from '@/store/wallet-store'
import { useAssetPrices } from './useAssetPrices'
import { usePortfolioSnapshot } from './usePortfolioSnapshot'

export function useWalletAssets(
  walletId: string | null,
  accountId: string | null,
  options?: Parameters<typeof usePortfolioSnapshot>[2]
) {
  const network = useWalletStore(state => state.currentNetwork)
  const portfolio = usePortfolioSnapshot(walletId, accountId, options)
  const prices = useAssetPrices(network)
  const [priceConsumer] = useState(() => Symbol())
  useEffect(() => {
    assetPriceClient.observePortfolio(priceConsumer, network, portfolio.model)
  }, [network, portfolio.model, priceConsumer])
  useEffect(
    () => () => assetPriceClient.observePortfolio(priceConsumer, network, null),
    [network, priceConsumer]
  )
  return { ...portfolio, prices }
}
