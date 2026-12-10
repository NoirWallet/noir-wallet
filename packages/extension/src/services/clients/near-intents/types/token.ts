export type { SwapCatalogToken as NearIntentsToken } from '@/core/portfolio/swap-catalog-token'

export type SwapIconRefreshState = Readonly<
  Record<
    string,
    Readonly<{
      nextAttemptAt: number
      failures: number
    }>
  >
>
