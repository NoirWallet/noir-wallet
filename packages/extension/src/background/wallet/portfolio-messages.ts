import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import type { BalanceStore } from '@/store/balance/background'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import { mapEvmWalletRuntimeError } from '../transactions/transfer/evm-wallet-runtime-error'
import type { createBackgroundEvmPortfolioCoordinator } from './evm-balance'

export function createPortfolioHandlers(
  balanceStore: BalanceStore,
  getEvmCoordinator: () => ReturnType<typeof createBackgroundEvmPortfolioCoordinator> | null
) {
  const handleBalances: MessageHandler<Parameters<BalanceStore['route']>[0]> = (
    message,
    _sender,
    sendResponse
  ) => balanceStore.route(message, sendResponse)

  return {
    GET_PORTFOLIO: handleBalances,
    GET_BITCOIN_ADDRESS_BALANCES: handleBalances,
    GET_EVM_PORTFOLIO(message: { readonly action?: 'read' | 'refresh' }, _sender, sendResponse) {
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
  } satisfies MessageHandlers
}
