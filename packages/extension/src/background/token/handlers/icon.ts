import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { lookupTokenContractIcon } from '@/services/clients/coingecko/token-contract-icon'
import type { MessageHandler } from '@/background/message-dispatch'
import type { MarketMessageType } from '@/background/price/message-types'
import type { MarketMessageHandlerDeps } from '@/background/price/handlers/support'

type IconMessageType = Extract<MarketMessageType, 'token/icon||'>

export function createTokenIcon(_deps: MarketMessageHandlerDeps) {
  return {
    'token/icon||'(message, _sender, sendResponse) {
      void lookupTokenContractIcon(message.identity as string, () => true).then(
        result => sendResponse(result),
        () => sendResponse(null)
      )
      return true
    }
  } satisfies Record<IconMessageType, MessageHandler>
}

export const iconRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'token/icon',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'token/icon||',
    parsed: true,
    keepPayloadAction: false
  }
]
