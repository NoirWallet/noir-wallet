export interface NearIntentsToken {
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

export type SwapIconRefreshState = Readonly<
  Record<
    string,
    Readonly<{
      nextAttemptAt: number
      failures: number
    }>
  >
>
