import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { runtimeFailure } from '@/background/runtime/response'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createList(deps: AccountMessageHandlerDeps) {
  const { multichainRuntime } = deps
  return {
    'network/list||'(message, _sender, sendResponse) {
      void multichainRuntime.accountNetworksCoordinator
        .readCatalog({ deriveMissingAddresses: message.deriveMissingAddresses })
        .then(result => sendResponse(result))
        .catch(error => {
          console.warn(
            '[Background] Account networks request failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse(runtimeFailure('Account networks unavailable'))
        })
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const listRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/list',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'network/list||',
    parsed: true,
    keepPayloadAction: false
  }
]
