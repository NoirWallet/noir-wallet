import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { parseAssetId } from '@/core/chains/registry'
import type { MarketMessageHandlerDeps } from '@/background/price/handlers/support'

export function createRefresh({
  assetPriceStore,
  refreshAssetPrices,
  runtimeNetworkReady
}: MarketMessageHandlerDeps) {
  return {
    'price/refresh||'(message, _sender, sendResponse) {
      void runtimeNetworkReady
        .then(async network => {
          if (message.network !== network) return null
          const assetId =
            typeof message.assetId === 'string' ? parseAssetId(message.assetId).id : undefined
          if (typeof message.swapTokenDecimals === 'number') {
            return assetId
              ? (await assetPriceStore).refreshSwapPrice(assetId, message.swapTokenDecimals)
              : null
          }
          return refreshAssetPrices(assetId)
        })
        .then(result => sendResponse({ result }))
        .catch(() => sendResponse({ result: null }))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const refreshRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'price/refresh',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'price/refresh||',
    parsed: true,
    keepPayloadAction: false
  }
]
