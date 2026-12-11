import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createReset(deps: AccountMessageHandlerDeps) {
  const { multichainRuntime, walletCleanupCoordinator } = deps
  return {
    'wallet/reset||'(_message, _sender, sendResponse) {
      walletCleanupCoordinator
        .reset()
        .then(async () => {
          await multichainRuntime.scheduleReload(undefined, true, false).catch(() => {
            console.warn('[Multichain Runtime] Reload after wallet reset failed')
          })
          sendResponse({ success: true })
        })
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Wallet reset failed'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const resetRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/reset',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'wallet/reset||',
    parsed: true,
    keepPayloadAction: false
  }
]
