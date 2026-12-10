import { backgroundSwapTokenCatalog } from '@/services/swap/background/token-catalog'
import type { MessageHandlers } from '../message-dispatch'

interface Dependencies {
  getIntentsProtocolCatalogKey: () => string | undefined
  refreshIntentsProtocolAssets: (force?: boolean) => Promise<void>
}

export function createSwapCatalogHandlers({
  getIntentsProtocolCatalogKey,
  refreshIntentsProtocolAssets
}: Dependencies) {
  return {
    GET_SWAP_TOKEN_CATALOG(_message, _sender, sendResponse) {
      void backgroundSwapTokenCatalog
        .read()
        .then(tokens => {
          sendResponse({ result: tokens })
          if (!getIntentsProtocolCatalogKey()) void refreshIntentsProtocolAssets().catch(() => {})
        })
        .catch(() =>
          sendResponse({
            error: 'Token list is temporarily unavailable. Please try again shortly.'
          })
        )
      return true
    },
    REFRESH_INTENTS_PROTOCOL_ASSETS(message, _sender, sendResponse) {
      void refreshIntentsProtocolAssets(message.force === true)
        .then(() => sendResponse({ result: { refreshed: true } }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Intents Token catalog could not be refreshed'
          })
        )
      return true
    }
  } satisfies MessageHandlers
}
