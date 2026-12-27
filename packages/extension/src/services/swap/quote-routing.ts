import type { RheaSwapQuoteView, RheaSwapRouteView } from '@/core/swap/rhea-quote-view'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import type { RheaSwapQuoteScope } from './rhea/rhea-swap-model'
import { RheaSwapHttpError } from '@/services/clients/crosschain-dex/error'
import type {
  LoadConfidentialViewerChoice,
  Quote,
  QuoteRequest,
  SwapBuildRequestRaw
} from '@/services/clients/crosschain-dex/protocol'

export interface SwapBuildInput {
  quote: Quote
  request: SwapBuildRequestRaw
  scope?: RheaSwapQuoteScope
  signal?: AbortSignal
  loadViewerChoice?: LoadConfidentialViewerChoice
}

export interface SwapPricingProvider {
  quote(request: QuoteRequest, signal?: AbortSignal, scope?: RheaSwapQuoteScope): Promise<unknown>
  build(input: SwapBuildInput): Promise<unknown>
}

type PricingRequest = Pick<
  SwapBuildRequestRaw,
  'fromChain' | 'toChain' | 'confidentiality' | 'swapType'
>

export interface SwapPricingRoute {
  readonly id: string
  readonly matches: (request: PricingRequest, scope?: RheaSwapQuoteScope) => boolean
  readonly provider: SwapPricingProvider | undefined
}

export function createSwapPricingRouter(
  dex: SwapPricingProvider,
  oneClick: SwapPricingProvider | undefined,
  additionalRoutes: readonly SwapPricingRoute[] = []
) {
  const routes: SwapPricingRoute[] = [
    {
      id: 'one-click',
      matches: request =>
        request.confidentiality === 'basic' || request.swapType === 'EXACT_OUTPUT',
      provider: oneClick
    },
    ...additionalRoutes.map(route => ({ ...route })),
    { id: 'crosschain-dex', matches: () => true, provider: dex }
  ]
  const ids = new Set<string>()
  for (const { id } of routes) {
    if (!id.trim() || id !== id.trim() || ids.has(id)) {
      throw new Error('Invalid swap pricing provider ID')
    }
    ids.add(id)
  }

  const acceptsLegacyQuotes = additionalRoutes.length === 0
  function select(request: PricingRequest, scope?: RheaSwapQuoteScope) {
    const { fromChain, toChain, confidentiality, swapType } = request
    const pair = { fromChain, toChain, confidentiality, swapType }
    const route = routes.find(candidate => candidate.matches(pair, scope))
    if (!route?.provider) {
      throw new Error(
        route?.id === 'one-click'
          ? 'Confidential transfer is unavailable'
          : 'Swap pricing provider is unavailable'
      )
    }
    return { id: route.id, provider: route.provider }
  }

  return {
    quote: select,
    build(request: PricingRequest, quote: Quote, scope?: RheaSwapQuoteScope) {
      const selected = select(request, scope)
      const quotedId = quote.raw.noirPricingProvider
      if (quotedId !== selected.id && !(quotedId === undefined && acceptsLegacyQuotes)) {
        throw new RheaSwapHttpError('QUOTE_EXPIRED', 'build', 'Quote expired. Get a new quote.')
      }
      return selected.provider
    }
  }
}

export type SwapRouteOption = RheaSwapRouteView & { readonly isBestPrice: boolean }

export function compareSwapRoutes(quote: RheaSwapQuoteView | null | undefined) {
  if (!quote) return { providerAlternatives: [], providerIsBestPrice: false }
  const selected = BigInt(quote.estimatedOut)
  const alternatives = quote.alternatives ?? []
  const best = alternatives.reduce((highest, route) => {
    const amount = BigInt(route.estimatedOut)
    return amount > highest ? amount : highest
  }, selected)
  return {
    providerIsBestPrice: selected === best && isRheaSwapQuoteFresh(quote),
    providerAlternatives: alternatives.map(route => ({
      ...route,
      isBestPrice: BigInt(route.estimatedOut) === best
    }))
  }
}
