import type { SwapShieldRuntime } from '@/ports/runtime/swap-shield'
import { ANALYTICS_EVENTS, trackEvent } from '@/background/platform/analytics/reporter'
import { dappHandler } from '@/background/dapp/shared/dapp-handler'
import {
  requestKeystoneEvmPersonalSignature,
  requestKeystoneEvmTransactionSignature
} from '@/background/hardware/keystone-evm-message-signing'
import {
  nearLedgerSigningBridge,
  solanaLedgerSigningBridge
} from '@/background/hardware/ledger-signing-bridge'
import { requestLedgerSignature } from '@/background/hardware/ledger-signing-coordinator'
import type { BackgroundMultichainRuntime } from '@/background/network/shared/multichain-runtime'
import { transactionRecorder } from '@/background/activity/transaction-recorder'
import { mapEvmWalletRuntimeError } from '@/background/network/evm/evm-wallet-runtime-error'
import { loadActiveNearTransferContext } from '@/background/network/near/near-transfer'
import { loadActiveSolanaTransferContext } from '@/background/network/solana/solana-transfer'
import { zcashTxMonitor } from '@/background/network/zcash/zcash-tx-monitor'
import { accountContextTransition } from '@/background/account/account-context-transition'
import { credentialSession } from '@/background/wallet/session/credential-session'
import {
  syncScheduler,
  WalletSyncNotIdleError,
  withTxSyncPause
} from '@/background/network/zcash/sync-scheduler'
import { catchUpAfterOnChainTx, markWalletNeedsCatchUp } from '@/background/network/zcash/tx-sync'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'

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
