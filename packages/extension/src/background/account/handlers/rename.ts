import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createRename(deps: AccountMessageHandlerDeps) {
  const { walletCleanupCoordinator } = deps
  return {
    'account/rename||'(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .renameAccount(message.walletId, message.accountId, message.displayName)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account rename failed'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const renameRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/rename',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/rename||',
    parsed: true,
    keepPayloadAction: false
  }
]
