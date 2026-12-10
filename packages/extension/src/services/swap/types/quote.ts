import type { RheaSwapQuoteView } from '@/services/swap/providers/rhea/model'
import type { ChainRef } from '@/services/clients/near-intents/private/viewer'
import type { NativeZecNearIntentsSwapReview } from '@/services/clients/near-intents/native-zec-swap'
import type { Network } from '@/types/wallet'
import type { SwapProviderId } from './provider'

export type SwapQuoteProviderId = SwapProviderId

export type SwapZcashFundingSource = 'transparent' | 'shielded'

export interface SwapQuoteAsset {
  readonly chain: ChainRef
  readonly assetId: string
  readonly decimals: number
}

/** Provider-neutral swap intent used to select providers and compare their quotes. */
export interface SwapQuoteRequest {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly tokenIn: SwapQuoteAsset
  readonly tokenOut: SwapQuoteAsset
  /** Base units of `tokenIn`. */
  readonly amountIn: string
  readonly slippageBps: number
  readonly sender: string
  readonly recipient: string
  readonly zcashFundingSource?: SwapZcashFundingSource
}

interface SwapQuoteTerms {
  /** Base units of the requested `tokenIn`. */
  readonly amountIn: string
  /** Base units of the requested `tokenOut`. */
  readonly amountOut: string
  readonly minAmountOut: string
  readonly appFeeBps?: number
  readonly receivedAt: number
  readonly expiresAt: number | null
  readonly routeLabel?: string
}

export interface RheaSwapQuote extends SwapQuoteTerms {
  readonly provider: 'rhea'
  readonly binding: Readonly<{ quoteHandle: string }>
  readonly view: RheaSwapQuoteView
}

export interface NearIntentsSwapQuote extends SwapQuoteTerms {
  readonly provider: 'near-intents'
  readonly binding: Readonly<{ quoteId: string; depositAddress: string }>
  readonly view: NativeZecNearIntentsSwapReview
}

/** Common quote result shape returned by every provider. */
export type SwapQuote = RheaSwapQuote | NearIntentsSwapQuote

export interface SwapQuoteProvider {
  readonly id: SwapQuoteProviderId
  supports(request: SwapQuoteRequest): boolean
  quote(request: SwapQuoteRequest, signal: AbortSignal): Promise<SwapQuote>
  /** Releases a quote session that will not be executed. */
  release(quote: SwapQuote): Promise<void>
}

export interface SwapQuoteFailure {
  readonly provider: SwapQuoteProviderId
  readonly error: unknown
}

/** Best quote returned across the runtime message boundary for execution. */
export type BestSwapQuoteResponse =
  | Readonly<{ provider: 'rhea'; quote: RheaSwapQuoteView }>
  | Readonly<{ provider: 'near-intents'; review: NativeZecNearIntentsSwapReview }>

export interface BestSwapQuoteResult {
  readonly best: SwapQuote
  /** Every compared quote; only `best` keeps an open quote session. */
  readonly candidates: readonly SwapQuote[]
  readonly failures: readonly SwapQuoteFailure[]
}
