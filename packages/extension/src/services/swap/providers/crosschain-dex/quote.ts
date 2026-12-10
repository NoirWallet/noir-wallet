import {
  amount,
  assertSingleStepSwap,
  isRecord,
  normalizeRoute,
  optionalText,
  record,
  serializeQuoteRequest,
  type Quote,
  type QuoteRequest,
  type SwapBuildRequestRaw
} from '@/services/clients/crosschain-dex/protocol'
import { RheaSwapHttpError } from '@/services/clients/crosschain-dex/error'

const MAXIMUM_BUILD_QUOTE_AGE_MS = 30_000

export function assertRheaSwapQuoteCanBuild(quote: Quote, now: number): void {
  if (now - quote.receivedAt > MAXIMUM_BUILD_QUOTE_AGE_MS) {
    throw new RheaSwapHttpError('QUOTE_EXPIRED', 'build', 'Quote expired. Get a new quote.')
  }
}

export function normalizeQuote(
  request: QuoteRequest,
  value: unknown,
  receivedAt = Date.now()
): Quote {
  const data = record(value, 'quote response')
  assertSingleStepSwap(data)
  const bestQuote = record(data.bestQuote, 'best quote')
  const route = normalizeRoute(bestQuote)
  const quoteId = optionalText(bestQuote.quoteId, 256)
  const { quoteWaitingTimeMs, sameChainTimeoutMs, crossChainTimeoutMs, ...buildRequest } =
    serializeQuoteRequest(request)
  const allQuotes = Array.isArray(data.allQuotes) ? data.allQuotes.filter(isRecord) : []
  const alternatives = allQuotes.flatMap(candidate => {
    try {
      return [normalizeRoute(candidate)]
    } catch {
      return []
    }
  })
  const rawExpiry = bestQuote.expiresAt ?? bestQuote.expirationTime
  const expiresAt =
    typeof rawExpiry === 'string' && /^\d{1,16}$/.test(rawExpiry) ? Number(rawExpiry) : rawExpiry
  return {
    fromChain: request.fromChain,
    toChain: request.toChain,
    tokenIn: request.tokenIn,
    tokenOut: request.tokenOut,
    amountIn: amount(request.amountIn, 'input amount'),
    estimatedOut: route.amountOut,
    minAmountOut: route.minAmountOut,
    route,
    alternatives,
    receivedAt,
    ...(typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) ? { expiresAt } : {}),
    ...(quoteId ? { id: quoteId } : {}),
    buildContext: {
      request: buildRequest,
      router: route.router,
      ...(route.market ? { market: route.market } : {}),
      expectedOut: route.amountOut,
      minAmountOut: route.minAmountOut,
      preSwap: bestQuote.preSwap ?? null,
      bridge: bestQuote.bridge ?? null,
      ...(route.bridgeProvider ? { bridgeProvider: route.bridgeProvider } : {}),
      ...(quoteId ? { quoteId } : {})
    },
    raw: { ...data, bestQuote, allQuotes }
  }
}

export function createSwapBuildRequest(quote: Quote): SwapBuildRequestRaw {
  const { request, ...route } = quote.buildContext
  return { ...request, ...route, enableDestinationSwap: false }
}
