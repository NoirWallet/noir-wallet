import { runtimeFailure } from '@/background/runtime/response'
import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { PortfolioMessageHandlerDeps } from '@/background/account/handlers/portfolio-support'

export function createUser(deps: PortfolioMessageHandlerDeps) {
  const { multichainRuntime } = deps
  return {
    'account/user||'(_message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator) {
        sendResponse(runtimeFailure('User EVM Tokens are unavailable'))
        return true
      }
      void multichainRuntime.userEvmAssetCoordinator
        .list()
        .then(result => sendResponse(result))
        .catch(() => sendResponse(runtimeFailure('User EVM Tokens could not be loaded')))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const userRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/user',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'account/user||',
    parsed: true,
    keepPayloadAction: false
  }
]
