import { readAdapters } from '@/infrastructure/chains/readers'
import { formatLogError, logger } from '@/lib/logger'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import { createBackgroundBitcoinPortfolioCoordinator } from './bitcoin-transfer'

export function createBackgroundBitcoinBalanceReader(network: Network) {
  return readAdapters.bitcoin.balance(network, () => ({
    portfolio: createBackgroundBitcoinPortfolioCoordinator(),
    onError: error => {
      const { currentWalletId, currentAccountId } = useWalletStore.getState()
      logger.warn(
        `Bitcoin portfolio refresh failed: ${formatLogError(error)}`,
        currentWalletId ?? undefined,
        currentAccountId ?? undefined
      )
    },
    onSettled: source => {
      if (source) void notifyBalanceChanged(source.chainAccount.scope, 'bitcoin')
    }
  }))
}
