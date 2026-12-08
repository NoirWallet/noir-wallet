import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import type { BalanceStore } from '@/store/balance/background'
import type { createBackgroundEvmPortfolioCoordinator } from '../evm-portfolio'
import { mapEvmWalletRuntimeError } from '../evm-wallet-runtime-error'

export function handlePortfolioMessage(
  message: Readonly<Record<string, unknown>>,
  sendResponse: (response: unknown) => void,
  balanceStore: BalanceStore,
  evmCoordinator: ReturnType<typeof createBackgroundEvmPortfolioCoordinator> | null
): boolean {
  if (message.type !== 'GET_EVM_PORTFOLIO') return balanceStore.route(message, sendResponse)
  if (!evmCoordinator) {
    sendResponse({ error: createEvmWalletRuntimeError('unavailable') })
    return true
  }
  const operation =
    message.action === 'read' ? evmCoordinator.readCachedActive() : evmCoordinator.refreshActive()
  void operation
    .then(result => sendResponse({ result }))
    .catch(error => sendResponse({ error: mapEvmWalletRuntimeError(error) }))
  return true
}
