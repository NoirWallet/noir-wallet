import { request } from '@/lib/runtime-request'
import { isRuntimeReply } from '@/background/runtime/response'
import {
  parseRheaSwapQuoteRequest,
  parseRheaSwapQuoteView,
  type RheaSwapQuoteRequest
} from '@/services/swap/providers/rhea'
import type {
  NativeZecNearIntentsSwapReview,
  PrepareNativeZecNearIntentsSwapInput
} from '@/services/clients/near-intents/native-zec-swap'
import type { BestSwapQuoteResponse } from '@/services/swap/types'
import { RheaSwapClientError } from '@/popup/pages/swap/client/rhea/errors'

function parseBestSwapQuoteResponse(value: unknown): BestSwapQuoteResponse {
  if (!isRuntimeReply(value)) throw new RheaSwapClientError('Swap returned an invalid response')
  if (!value.ok) throw new RheaSwapClientError(value.error)
  const result = value.result
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new RheaSwapClientError('Swap returned an invalid response')
  }
  const { provider, quote, review } = result as Record<string, unknown>
  if (provider === 'rhea') {
    return Object.freeze({ provider, quote: parseRheaSwapQuoteView(quote) })
  }
  if (
    provider === 'near-intents' &&
    review &&
    typeof review === 'object' &&
    typeof (review as Partial<NativeZecNearIntentsSwapReview>).quoteId === 'string'
  ) {
    return Object.freeze({ provider, review: review as NativeZecNearIntentsSwapReview })
  }
  throw new RheaSwapClientError('Swap returned an invalid response')
}

/** Quotes a public wallet swap and returns the best executable provider quote. */
export async function quoteBestSwap(input: {
  readonly request: RheaSwapQuoteRequest
  readonly zcashFundingSource?: 'transparent' | 'shielded'
  readonly nearIntents?: PrepareNativeZecNearIntentsSwapInput
}): Promise<BestSwapQuoteResponse> {
  return parseBestSwapQuoteResponse(
    await request({
      type: 'swap/quote',
      action: 'best',
      request: parseRheaSwapQuoteRequest(input.request),
      ...(input.zcashFundingSource ? { zcashFundingSource: input.zcashFundingSource } : {}),
      ...(input.nearIntents ? { nearIntents: input.nearIntents } : {})
    })
  )
}
