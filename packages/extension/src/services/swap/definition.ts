import type { Network } from '@/types/wallet'
import type { SwapQuote, SwapQuoteProvider, SwapQuoteRequest } from './types'
import type { SwapProviderId } from './types/provider'

export interface SwapProviderDefinition<P extends SwapProviderId = SwapProviderId> {
  readonly id: P
  /** Lower wins when two quotes are otherwise equal. */
  readonly order: number
  readonly availability: Readonly<{
    networks: readonly Network[]
  }>
  supports(request: SwapQuoteRequest): boolean
}

/** Quote-session adapter shared by every swap provider. */
export type SwapProviderAdapter = SwapQuoteProvider

export type { SwapQuote, SwapQuoteRequest }
