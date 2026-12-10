import type { NativeZecNearIntentsSwapReview } from '@/services/clients/near-intents/native-zec-swap'
import type {
  NearIntentsSwapQuote,
  SwapQuoteProvider,
  SwapQuoteRequest
} from '@/services/swap/types'
import { SWAP_PROVIDERS } from '@/services/swap/registry'

export function toNearIntentsSwapQuote(
  review: NativeZecNearIntentsSwapReview,
  receivedAt = Date.now()
): NearIntentsSwapQuote {
  return Object.freeze({
    provider: 'near-intents' as const,
    amountIn: review.amountZats,
    amountOut: review.expectedOutputRaw,
    minAmountOut: review.minimumOutputRaw,
    ...(review.appFeeBps === undefined ? {} : { appFeeBps: review.appFeeBps }),
    receivedAt,
    expiresAt: review.expiresAt,
    routeLabel: 'Near Intents',
    binding: Object.freeze({ quoteId: review.quoteId, depositAddress: review.depositAddress }),
    view: review
  })
}

/**
 * The quote session is owned by the native ZEC Near Intents service, which binds
 * the deposit address and refund owner for later execution.
 */
export function createNearIntentsSwapQuoteProvider(deps: {
  readonly available: (request: SwapQuoteRequest) => boolean
  readonly prepare: (request: SwapQuoteRequest) => Promise<NativeZecNearIntentsSwapReview>
  readonly cancel: (quoteId: string) => Promise<unknown>
}): SwapQuoteProvider {
  return {
    id: 'near-intents',
    supports: request =>
      SWAP_PROVIDERS['near-intents'].supports(request) && deps.available(request),
    quote: async request => toNearIntentsSwapQuote(await deps.prepare(request)),
    release: async quote => {
      if (quote.provider === 'near-intents') await deps.cancel(quote.binding.quoteId)
    }
  }
}
