import type { PortfolioSourceSnapshot } from '@/core/portfolio'
import type { StorageV2GenerationId } from '@/core/storage/storage-v2-types'

export interface PortfolioSourceRefreshOptions {
  readonly awaitBitcoin?: boolean
  readonly requireNewBitcoinScan?: boolean
  readonly trackBlockHeight?: (chainId: string) => boolean
}

export interface ActivePortfolioSource {
  readonly generationId: StorageV2GenerationId
  readonly chainAccount: PortfolioSourceSnapshot['chainAccount']
  readonly source: PortfolioSourceSnapshot
  readonly blockHeight?: number
}

export interface PortfolioSourceReader {
  readonly readCachedActiveSource: (
    context: Pick<ActivePortfolioSource, 'generationId' | 'chainAccount'>
  ) => Promise<ActivePortfolioSource | null>
  readonly refreshActiveSource?: (
    options: PortfolioSourceRefreshOptions
  ) => Promise<ActivePortfolioSource | null>
  readonly reportError?: (error: unknown, chainId: string) => void
}

export interface PortfolioSourceRegistration {
  readonly chainId: string
  readonly reader: PortfolioSourceReader
}
