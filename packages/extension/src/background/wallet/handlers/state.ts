import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { credentialSession } from '@/background/wallet/session/credential-session'
import type { SessionMessageHandlerDeps } from '@/background/wallet/session/handlers/support'

export function createState(deps: SessionMessageHandlerDeps) {
  const { backgroundAutoLock } = deps
  return {
    'wallet/state||'(_message, _sender, sendResponse) {
      credentialSession
        .hasUnlockSession()
        .then(active => {
          sendResponse({ active })
          if (!active) {
            void backgroundAutoLock.reconcile().catch(error => {
              console.warn('[Background] Auto-lock reconciliation failed:', error)
            })
          }
        })
        .catch(() => sendResponse({ active: false }))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const stateRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/state',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/state||',
    parsed: true,
    keepPayloadAction: false
  }
]
