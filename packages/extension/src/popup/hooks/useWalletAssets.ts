import { useWalletStore } from '@/store/wallet-store'
import { useAssetPrices } from './useAssetPrices'
import { usePortfolioSnapshot } from './usePortfolioSnapshot'
import type { AssetPriceDemand } from '@/core/prices/asset-price-channel'

export function useWalletAssets(
  walletId: string | null,
  accountId: string | null,
  options?: Parameters<typeof usePortfolioSnapshot>[2] & { readonly priceDemand?: AssetPriceDemand }
) {
  const network = useWalletStore(state => state.currentNetwork)
  const portfolio = usePortfolioSnapshot(walletId, accountId, options)
  const prices = useAssetPrices(network, true, options?.priceDemand)
  return { ...portfolio, prices }
}
