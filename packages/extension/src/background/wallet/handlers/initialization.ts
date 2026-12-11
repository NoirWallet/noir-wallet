import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { SessionMessageHandlerDeps } from '@/background/wallet/session/handlers/support'

export function createInitialization(deps: SessionMessageHandlerDeps) {
  const { silentInitializeWasm } = deps
  return {
    'wallet/initialization||'(_message, _sender, sendResponse) {
      silentInitializeWasm()
        .then(() => sendResponse({ ready: true }))
        .catch(() => sendResponse({ ready: false }))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const initializationRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/initialization',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/initialization||',
    parsed: true,
    keepPayloadAction: false
  }
]
