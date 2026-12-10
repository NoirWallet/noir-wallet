import type { OneClickQuote } from '@/services/clients/near-intents/one-click/quote'
import type { OneClickViewer } from '@/core/transactions/domain/one-click-order'

export interface QuoteParams {
  originAsset: string
  destinationAsset: string
  amount: string
  refundTo: string
  recipient: string
  slippageTolerance?: number
  validateQuoteRequest?: boolean
  viewer: OneClickViewer | null
  signal?: AbortSignal
}

export interface QuoteResult {
  quoteStatus: 'success' | 'error'
  message?: string
  quoteSuccessResult?: {
    quote: OneClickQuote
  }
}
