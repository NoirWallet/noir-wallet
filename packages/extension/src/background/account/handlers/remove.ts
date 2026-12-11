import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createRemove(deps: AccountMessageHandlerDeps) {
  const { walletCleanupCoordinator } = deps
  return {
    'account/remove||'(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .removeAccount(message.walletId, message.accountId, message.verification)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account cleanup failed'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const removeRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/remove',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/remove||',
    parsed: true,
    keepPayloadAction: false
  }
]
