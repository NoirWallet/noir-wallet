import {
  parseRheaSwapQuoteRequest,
  type RheaSwapQuoteRequest,
  type RheaSwapQuoteView,
  type RheaSwapReviewView
} from '@/services/swap/providers/rhea/model'
import {
  parseRheaSwapQuoteView,
  parseRheaSwapReviewView
} from '@/services/swap/providers/rhea/runtime'
import { assertAccepted, unwrap, type RuntimeMessenger } from './transport'

export function createQuoteClient(send: RuntimeMessenger) {
  return Object.freeze({
    quote: async (
      requestValue: RheaSwapQuoteRequest,
      purpose?:
        | 'wallet-swap'
        | 'public-cross-chain-send'
        | 'confidential-funding'
        | 'private-swap'
        | 'private-transfer'
        | 'private-cross-chain-send'
        | 'private-cross-chain-withdraw'
        | 'public-private-move'
        | 'public-private-send',
      zcashFundingSource?: 'transparent' | 'shielded'
    ): Promise<RheaSwapQuoteView> => {
      const request = parseRheaSwapQuoteRequest(requestValue)
      return unwrap(
        await send({
          type: 'swap/quote',
          action: 'rhea',
          request,
          ...(purpose ? { purpose } : {}),
          ...(zcashFundingSource ? { zcashFundingSource } : {})
        }),
        parseRheaSwapQuoteView
      )
    },
    selectRoute: async (quoteHandle: string, routeIndex: number): Promise<RheaSwapQuoteView> =>
      unwrap(
        await send({ type: 'swap/quote', action: 'select', quoteHandle, routeIndex }),
        parseRheaSwapQuoteView
      ),
    prepare: async (quoteHandle: string): Promise<RheaSwapReviewView> =>
      unwrap(
        await send({ type: 'swap/quote', action: 'prepare', quoteHandle }),
        parseRheaSwapReviewView
      ),
    discard: async (quoteHandle: string): Promise<void> => {
      const response = await send({ type: 'swap/submission', action: 'discard', quoteHandle })
      assertAccepted(response, 'Could not discard the swap quote.')
    }
  })
}
