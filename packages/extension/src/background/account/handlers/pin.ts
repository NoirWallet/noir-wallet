import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createPin(deps: AccountMessageHandlerDeps) {
  const { walletCleanupCoordinator } = deps
  return {
    'account/pin||'(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .setAccountPinned(message.walletId, message.accountId, message.pinned)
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

export const pinRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/pin',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/pin||',
    parsed: true,
    keepPayloadAction: false
  }
]
