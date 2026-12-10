import type { RheaSwapQuoteView } from '@/services/swap/providers/rhea/model'
import { SWAP_PROVIDERS } from '@/services/swap/registry'
import type { RheaSwapQuote, SwapQuoteProvider, SwapQuoteRequest } from '@/services/swap/types'

export function toRheaSwapQuote(view: RheaSwapQuoteView, amountIn: string): RheaSwapQuote {
  return Object.freeze({
    provider: 'rhea' as const,
    amountIn,
    amountOut: view.estimatedOut,
    minAmountOut: view.minAmountOut,
    ...(view.appFeeBps === undefined ? {} : { appFeeBps: view.appFeeBps }),
    receivedAt: view.receivedAt,
    expiresAt: view.expiresAt,
    routeLabel: view.routerName ?? view.router,
    binding: Object.freeze({ quoteHandle: view.quoteHandle }),
    view
  })
}

/**
 * RHEA aggregates its own routers and returns its best route; alternative
 * route selection stays inside the RHEA quote session.
 */
export function createRheaSwapQuoteProvider(deps: {
  readonly available: (request: SwapQuoteRequest) => boolean
  readonly quote: (request: SwapQuoteRequest, signal: AbortSignal) => Promise<RheaSwapQuoteView>
  readonly discard: (quoteHandle: string) => Promise<unknown>
}): SwapQuoteProvider {
  return {
    id: 'rhea',
    supports: request => SWAP_PROVIDERS.rhea.supports(request) && deps.available(request),
    quote: async (request, signal) =>
      toRheaSwapQuote(await deps.quote(request, signal), request.amountIn),
    release: async quote => {
      if (quote.provider === 'rhea') await deps.discard(quote.binding.quoteHandle)
    }
  }
}
