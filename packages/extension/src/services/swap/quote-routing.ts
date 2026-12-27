import type { RheaSwapQuoteView, RheaSwapRouteView } from '@/core/swap/rhea-quote-view'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import type { RheaSwapQuoteScope } from './rhea/rhea-swap-model'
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

export function selectSwapProvider(
  request: Pick<QuoteRequest, 'confidentiality' | 'swapType'>,
  providers: { dex: SwapPricingProvider; oneClick?: SwapPricingProvider }
): SwapPricingProvider {
  if (request.confidentiality !== 'basic' && request.swapType !== 'EXACT_OUTPUT')
    return providers.dex
  if (!providers.oneClick) throw new Error('Confidential transfer is unavailable')
  return providers.oneClick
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
