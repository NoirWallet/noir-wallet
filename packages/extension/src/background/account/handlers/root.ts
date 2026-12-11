import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { mapEvmWalletRuntimeError } from '@/background/network/evm/evm-wallet-runtime-error'
import type { PortfolioMessageHandlerDeps } from '@/background/account/handlers/portfolio-support'

export function createRoot(deps: PortfolioMessageHandlerDeps) {
  const { getEvmCoordinator } = deps
  return {
    'account||'(message: { readonly action?: 'read' | 'refresh' }, _sender, sendResponse) {
      const evmCoordinator = getEvmCoordinator()
      if (!evmCoordinator) {
        sendResponse({ error: createEvmWalletRuntimeError('unavailable') })
        return true
      }
      const operation =
        message.action === 'read'
          ? evmCoordinator.readCachedActive()
          : evmCoordinator.refreshActive()
      void operation
        .then(result => sendResponse({ result }))
        .catch(error => sendResponse({ error: mapEvmWalletRuntimeError(error) }))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const rootRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'account||',
    parsed: true,
    keepPayloadAction: true
  }
]
