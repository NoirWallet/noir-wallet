import { registeredRuntimes } from '../bootstrap/chain-runtime'
import { backgroundServices } from '../bootstrap/services'
import { handleAccountSwitched } from './session-transitions'
import { WalletCleanupCoordinator } from './wallet-cleanup'

export function createWalletCleanupCoordinator(): WalletCleanupCoordinator {
  return new WalletCleanupCoordinator(
    handleAccountSwitched,
    async () => {
      for (const runtime of registeredRuntimes) {
        await runtime.controller?.()?.clearPendingTransfers()
      }
      await backgroundServices.rheaSwapTransactionMonitor?.clear()
    },
    (walletId, accountIds) =>
      backgroundServices.rheaSwapTransactionMonitor?.removeAccounts(walletId, accountIds) ??
      Promise.resolve()
  )
}
