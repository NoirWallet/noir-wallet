import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { credentialSession } from '@/background/wallet/session/credential-session'
import type { SessionMessageHandlerDeps } from '@/background/wallet/session/handlers/support'

export function createAutoLock(deps: SessionMessageHandlerDeps) {
  const { backgroundAutoLock } = deps
  return {
    'wallet/auto-lock||'(_message, _sender, sendResponse) {
      backgroundAutoLock
        .reconcile()
        .then(() => credentialSession.hasUnlockSession())
        .then(active => sendResponse({ active }))
        .catch(() => sendResponse({ error: 'Unable to check wallet auto-lock' }))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const autoLockRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/auto-lock',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/auto-lock||',
    parsed: true,
    keepPayloadAction: false
  }
]
