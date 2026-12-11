import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createCreated(deps: AccountMessageHandlerDeps) {
  const { handleWalletCreated } = deps
  return {
    'wallet/created||'(message, _sender, sendResponse) {
      handleWalletCreated(message.password)
        .then(credentials => sendResponse({ success: true, credentialStatus: credentials.status }))
        .catch(error => {
          console.warn('[Background] Wallet credential provisioning failed:', error)
          sendResponse({
            error: error instanceof Error ? error.message : 'Wallet credential provisioning failed'
          })
        })
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const createdRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/created',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/created||',
    parsed: true,
    keepPayloadAction: false
  }
]
