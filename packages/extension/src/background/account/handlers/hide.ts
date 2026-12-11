import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createHide(deps: AccountMessageHandlerDeps) {
  const { walletCleanupCoordinator } = deps
  return {
    'account/hide||'(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .setAccountHidden(message.walletId, message.accountId, message.hidden)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account preference update failed'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const hideRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/hide',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/hide||',
    parsed: true,
    keepPayloadAction: false
  }
]
