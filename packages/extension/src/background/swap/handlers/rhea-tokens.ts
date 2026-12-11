import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { respondRhea, type SwapMessageHandlerDeps } from '@/background/swap/handlers/support'

export function createRheaTokens(deps: SwapMessageHandlerDeps) {
  const { rhea } = deps
  return {
    'swap/rhea-tokens||'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/rhea-tokens||',
        rhea.readTokens({
          direction: message.direction as 'from' | 'cross-chain-to',
          tokenListChainIds: message.tokenListChainIds as readonly number[],
          refresh: message.refresh === true
        }),
        sendResponse,
        'result'
      )
    }
  } satisfies Record<string, MessageHandler>
}

export const rheaTokensRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/rhea-tokens',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'swap/rhea-tokens||',
    parsed: true,
    keepPayloadAction: false
  }
]
