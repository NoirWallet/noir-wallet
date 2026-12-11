import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { accountContextTransition } from '@/background/account/account-context-transition'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createAdd(deps: AccountMessageHandlerDeps) {
  const { balanceStore, handleAddWalletAccount } = deps
  return {
    'account/add||'(message, _sender, sendResponse) {
      accountContextTransition
        .runActiveOperation(() =>
          handleAddWalletAccount(message.walletId, message.accountName, {
            ...(message.birthdayHeight === undefined
              ? {}
              : { birthdayHeight: message.birthdayHeight }),
            ...(message.expectedDerivationIndex === undefined
              ? {}
              : { expectedDerivationIndex: message.expectedDerivationIndex })
          })
        )
        .then(result => {
          sendResponse({ success: true, ...result })
          // Inventory reconciliation advances the generation and invalidates active portfolio caches.
          void balanceStore.refreshActive().catch(error => {
            console.warn(
              '[Portfolio] Account inventory refresh failed:',
              error instanceof Error ? error.name : 'UnknownError'
            )
          })
        })
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account setup failed'
          })
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const addRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/add',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/add||',
    parsed: true,
    keepPayloadAction: false
  }
]
