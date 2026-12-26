import { backgroundState } from '../bootstrap/runtime-state'
import { backgroundServices } from '../bootstrap/services'
import { handleAccountSwitched } from './session-transitions'
import { WalletCleanupCoordinator } from './wallet-cleanup'

export function createWalletCleanupCoordinator(): WalletCleanupCoordinator {
  return new WalletCleanupCoordinator(
    handleAccountSwitched,
    async () => {
      await backgroundState.evmTransferRouter?.clearPendingTransfers()
      await backgroundState.bitcoinTransferController?.clearPendingTransfers()
      await backgroundState.solanaTransferController?.clearPendingTransfers()
      await backgroundState.nearTransferController?.clearPendingTransfers()
      await backgroundServices.rheaSwapTransactionMonitor?.clear()
    },
    (walletId, accountIds) =>
      backgroundServices.rheaSwapTransactionMonitor?.removeAccounts(walletId, accountIds) ??
      Promise.resolve()
  )
}
