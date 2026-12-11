import { runtimeFailure } from '@/background/runtime/response'
import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { backgroundSwapTokenCatalog } from '@/services/swap/dispatch'
import type { SwapMessageHandlerDeps } from '@/background/swap/handlers/support'

export function createTokens(deps: SwapMessageHandlerDeps) {
  return {
    'swap/tokens||'(_message, _sender, sendResponse) {
      void backgroundSwapTokenCatalog
        .read()
        .then(tokens => {
          sendResponse(tokens)
          if (!deps.getNearIntentsProtocolCatalogKey())
            void deps.refreshNearIntentsProtocolAssets().catch(() => {})
        })
        .catch(() =>
          sendResponse(
            runtimeFailure('Token list is temporarily unavailable. Please try again shortly.')
          )
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const tokensRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/tokens',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'swap/tokens||',
    parsed: true,
    keepPayloadAction: false
  }
]
