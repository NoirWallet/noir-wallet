import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createInspectZcashHistory(deps: AccountMessageHandlerDeps) {
  const { handleInspectNextZcashAccountHistory } = deps
  return {
    'account/inspect-zcash-history||'(message, _sender, sendResponse) {
      handleInspectNextZcashAccountHistory(message.walletId)
        .then(result => sendResponse({ success: true, ...result }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error ? error.message : 'Unable to inspect Zcash account history'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const inspectZcashHistoryRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/inspect-zcash-history',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/inspect-zcash-history||',
    parsed: true,
    keepPayloadAction: false
  }
]
