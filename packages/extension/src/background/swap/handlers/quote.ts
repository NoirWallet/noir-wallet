import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { PrivateQuotePurpose } from '@/services/swap/providers/rhea/model'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapTrustedMessageType } from '@/background/swap/message-types'
import {
  quoteHandle,
  respondRhea,
  type SwapMessageHandlerDeps
} from '@/background/swap/handlers/support'

type QuoteMessageType = Extract<
  SwapTrustedMessageType,
  'swap/quote|rhea|' | 'swap/quote|best|' | 'swap/quote|select|' | 'swap/quote|prepare|'
>

export function createQuote(deps: SwapMessageHandlerDeps) {
  const { rhea } = deps
  return {
    'swap/quote|rhea|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/quote|rhea|',
        rhea.quote(
          message.request,
          message.purpose as PrivateQuotePurpose | undefined,
          message.zcashFundingSource
        ),
        sendResponse,
        'result'
      )
    },
    'swap/quote|best|'(message, _sender, sendResponse) {
      return respondRhea('swap/quote|best|', rhea.quoteBest(message), sendResponse, 'result')
    },
    'swap/quote|select|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/quote|select|',
        rhea.selectRoute(quoteHandle(message), message.routeIndex as number),
        sendResponse,
        'result'
      )
    },
    'swap/quote|prepare|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/quote|prepare|',
        rhea.prepare(quoteHandle(message)),
        sendResponse,
        'result'
      )
    }
  } satisfies Record<QuoteMessageType, MessageHandler>
}

export const quoteRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/quote',
    auth: 'session',
    action: 'rhea',
    chain: '',
    handler: 'swap/quote|rhea|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/quote',
    auth: 'session',
    action: 'best',
    chain: '',
    handler: 'swap/quote|best|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/quote',
    auth: 'session',
    action: 'select',
    chain: '',
    handler: 'swap/quote|select|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/quote',
    auth: 'session',
    action: 'prepare',
    chain: '',
    handler: 'swap/quote|prepare|',
    parsed: true,
    keepPayloadAction: false
  }
]
