import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MarketMessageHandlerDeps } from '@/background/price/handlers/support'

export function createMarket({ assetPriceStore }: MarketMessageHandlerDeps) {
  return {
    'assets/market/history||'(message, _sender, sendResponse) {
      void assetPriceStore
        .then(store => store.getMarketHistory(message.assetId, message.range, message.action))
        .then(sendResponse)
        .catch(() => sendResponse({ error: 'Asset market history unavailable' }))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const marketRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'assets/market/history',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'assets/market/history||',
    parsed: true,
    keepPayloadAction: true
  }
]
