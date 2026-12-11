import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createSwitched(deps: AccountMessageHandlerDeps) {
  const { handleAccountSwitchedMessage } = deps
  return {
    'account/switched||'(message, _sender, sendResponse) {
      handleAccountSwitchedMessage(message.walletId, message.accountId)
        .then(() => sendResponse({ success: true }))
        .catch(error => sendResponse({ error: error.message }))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const switchedRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/switched',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'account/switched||',
    parsed: true,
    keepPayloadAction: false
  }
]
