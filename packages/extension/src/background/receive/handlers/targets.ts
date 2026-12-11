import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createTargets(deps: AccountMessageHandlerDeps) {
  const { multichainRuntime } = deps
  return {
    'receive/targets||'(message, _sender, sendResponse) {
      void multichainRuntime.additionalReceiveTargetsCoordinator
        .readActive({
          keyDomainId: parseKeyDomainId(message.walletId),
          accountId: parseAccountId(message.accountId)
        })
        .then(result => sendResponse(result))
        .catch(error => {
          console.warn(
            '[Background] Receive targets request failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse(new Error('Receive targets unavailable'))
        })
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const targetsRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'receive/targets',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'receive/targets||',
    parsed: true,
    keepPayloadAction: false
  }
]
