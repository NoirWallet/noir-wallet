export interface SwapCatalogToken {
  assetId: string
  blockchain: string
  contractAddress?: string | null
  decimals: number
  icon?: string | null
  price: number
  priceUpdatedAt: string
  symbol: string
  name?: string
  coingeckoId?: string | null
  coingeckoIcon?: string | null
}
