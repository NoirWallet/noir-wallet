import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createSwitch(deps: AccountMessageHandlerDeps) {
  const { handleSwitchWalletAccount } = deps
  return {
    'account/switch||'(message, _sender, sendResponse) {
      handleSwitchWalletAccount(message.walletId, message.accountId)
        .then(result => sendResponse({ success: true, ...result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account switch failed'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const switchRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/switch',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/switch||',
    parsed: true,
    keepPayloadAction: false
  }
]
