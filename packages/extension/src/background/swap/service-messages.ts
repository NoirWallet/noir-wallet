import { routeSwapServiceMessage, type SwapMessageDeps } from '@/services/swap/background'
import { SWAP_SESSION_MESSAGE_TYPES, SWAP_TRUSTED_MESSAGE_TYPES } from '@/services/swap/messages'
import type { MessageHandler, MessageHandlers } from '../message-dispatch'

export function createSwapServiceMessageHandlers(deps: SwapMessageDeps) {
  const session: MessageHandler = (message, sender, respond) =>
    routeSwapServiceMessage(message, sender, respond, deps, 'session')
  const trusted: MessageHandler = (message, sender, respond) =>
    routeSwapServiceMessage(message, sender, respond, deps, 'trusted')
  return {
    session: Object.fromEntries(SWAP_SESSION_MESSAGE_TYPES.map(type => [type, session])),
    trusted: {
      ...Object.fromEntries(SWAP_TRUSTED_MESSAGE_TYPES.map(type => [type, trusted])),
      REFRESH_INTENTS_PROTOCOL_ASSETS(message, _sender, respond) {
        void deps
          .refreshNearIntentsProtocolAssets(message.force === true)
          .then(() => respond({ result: { refreshed: true } }))
          .catch(error =>
            respond({
              error:
                error instanceof Error && error.message.length <= 256
                  ? error.message
                  : 'Intents Token catalog could not be refreshed'
            })
          )
        return true
      }
    }
  } satisfies Record<'session' | 'trusted', MessageHandlers>
}
