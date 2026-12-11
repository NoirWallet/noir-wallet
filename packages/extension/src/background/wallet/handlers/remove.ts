import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createRemove(deps: AccountMessageHandlerDeps) {
  const { walletCleanupCoordinator } = deps
  return {
    'wallet/remove||'(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .removeWallet(message.walletId, message.verification)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Wallet cleanup failed'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const removeRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/remove',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'wallet/remove||',
    parsed: true,
    keepPayloadAction: false
  }
]
