import type { SwapShieldRuntime } from '@/ports/runtime/swap-shield'
import { ANALYTICS_EVENTS, trackEvent } from '../analytics/reporter'
import { dappHandler } from '../dapp/dapp-handler'
import {
  requestKeystoneEvmPersonalSignature,
  requestKeystoneEvmTransactionSignature
} from '../hardware/keystone-evm-message-signing'
import {
  nearLedgerSigningBridge,
  solanaLedgerSigningBridge
} from '../hardware/ledger-signing-bridge'
import { requestLedgerSignature } from '../hardware/ledger-signing-coordinator'
import type { BackgroundMultichainRuntime } from '../network/multichain-runtime'
import { transactionRecorder } from '../transactions/transaction-recorder'
import { mapEvmWalletRuntimeError } from '../transactions/transfer/evm-wallet-runtime-error'
import { loadActiveNearTransferContext } from '../transactions/transfer/near-transfer'
import { loadActiveSolanaTransferContext } from '../transactions/transfer/solana-transfer'
import { zcashTxMonitor } from '../transactions/zcash-tx-monitor'
import { accountContextTransition } from '../wallet/account-context-transition'
import { credentialSession } from '../wallet/credentials/credential-session'
import { syncScheduler, WalletSyncNotIdleError, withTxSyncPause } from '../wallet/sync-scheduler'
import { catchUpAfterOnChainTx, markWalletNeedsCatchUp } from '../wallet/tx-sync'
import { backgroundZcashWalletRuntime } from '../wallet/zcash-wallet-runtime'

export function createSwapShieldRuntime(
  getMultichainRuntime: () => BackgroundMultichainRuntime
): SwapShieldRuntime {
  return {
    accounts: {
      runActiveOperation: operation => accountContextTransition.runActiveOperation(operation),
      loadActiveNearTransferContext,
      loadActiveSolanaTransferContext
    },
    analytics: { events: { SWAP_COMPLETED: ANALYTICS_EVENTS.SWAP_COMPLETED }, track: trackEvent },
    credentials: credentialSession,
    getEvmMonitor: () => getMultichainRuntime().evmTransactionMonitor,
    getEvmRouter: () => getMultichainRuntime().evmTransferRouter,
    ledger: {
      nearLedger: nearLedgerSigningBridge,
      solanaLedger: solanaLedgerSigningBridge,
      requestLedgerSignature,
      requestKeystoneEvmPersonalSignature,
      requestKeystoneEvmTransactionSignature
    },
    mapEvmWalletRuntimeError,
    wallet: {
      credentials: credentialSession,
      zcash: backgroundZcashWalletRuntime,
      sync: {
        pauseForTx: () => syncScheduler.pauseForTx(),
        resumeAfterTx: () => syncScheduler.resumeAfterTx(),
        waitForWalletSyncIdle: (walletId, timeoutMs) =>
          syncScheduler.waitForWalletSyncIdle(walletId, timeoutMs),
        withTxSyncPause,
        notIdleError: WalletSyncNotIdleError
      },
      transactions: {
        addTransaction: request => transactionRecorder.addTransaction(request),
        updateTransaction: async (...args) => {
          await transactionRecorder.updateTransaction(...args)
        }
      },
      zcashMonitor: zcashTxMonitor,
      addressesChanged: params => dappHandler.notifyAccountAddressesChanged(params),
      markWalletNeedsCatchUp,
      catchUpAfterOnChainTx
    },
    readAccountCatalog: () => getMultichainRuntime().accountNetworksCoordinator.readCatalog()
  }
}
