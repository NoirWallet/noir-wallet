import type { MessageHandler, MessageHandlers } from '@/background/message-dispatch'
import { createMarket } from '@/background/assets/handlers/market'
import { createTokenIcon } from '@/background/token/handlers/icon'
import { createRefresh } from './handlers/refresh'
import type { MarketMessageHandlerDeps } from './handlers/support'
import type { MarketMessageType } from './message-types'

export type { MarketMessageHandlerDeps } from './handlers/support'

export function createMarketMessageHandlers(deps: MarketMessageHandlerDeps): MessageHandlers {
  return {
    ...createTokenIcon(deps),
    ...createRefresh(deps),
    ...createMarket(deps)
  } satisfies Record<MarketMessageType, MessageHandler>
}
