import { runtimeFailure } from '@/background/runtime/response'
import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { SwapMessageHandlerDeps } from '@/background/swap/handlers/support'

export function createRefreshAssets(deps: SwapMessageHandlerDeps) {
  return {
    'swap/refresh-assets||'(message, _sender, sendResponse) {
      void deps
        .refreshNearIntentsProtocolAssets(message.force === true)
        .then(() => sendResponse({ refreshed: true }))
        .catch(error =>
          sendResponse(
            runtimeFailure(
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Intents Token catalog could not be refreshed'
            )
          )
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const refreshAssetsRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/refresh-assets',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'swap/refresh-assets||',
    parsed: true,
    keepPayloadAction: false
  }
]
