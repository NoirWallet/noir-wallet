import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createRename(deps: AccountMessageHandlerDeps) {
  const { walletCleanupCoordinator } = deps
  return {
    'wallet/rename||'(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .renameNativeWallet(message.walletId, message.displayName)
        .then(result => sendResponse({ success: true, result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Wallet rename failed'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const renameRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/rename',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'wallet/rename||',
    parsed: true,
    keepPayloadAction: false
  }
]
