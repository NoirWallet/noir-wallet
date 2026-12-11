import { syncScheduler } from './sync-scheduler'
import { waitForHydration, useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from '../../account/account-context-transition'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { handleBackgroundZcashTx } from './zcash-transaction-execution'
import type { MessageHandlers } from '../../message-dispatch'
import type { BackgroundMultichainRuntime } from '../shared/multichain-runtime'
import type { createZcashAccountOperations } from './zcash-account-operations'
import type { createBackgroundZcashTransactionRuntime } from './background-zcash-transaction-runtime'
import type { RheaSwapTransactionMonitor } from '@/services/swap/dispatch'

type ZcashTransactionRuntime = ReturnType<typeof createBackgroundZcashTransactionRuntime>
type Dependencies = Pick<
  ReturnType<typeof createZcashAccountOperations>,
  'withZcashAccountOperation'
> &
  Pick<ZcashTransactionRuntime, 'recordUncertainBroadcast'> & {
    multichainRuntime: Pick<BackgroundMultichainRuntime, 'confidentialFundingCoordinator'>
    rheaSwapTransactionMonitor: RheaSwapTransactionMonitor | null
    zcashTransactionAccountRuntime: ReturnType<ZcashTransactionRuntime['createAccountRuntime']>
  }

export function createWalletSyncHandlers({
  multichainRuntime,
  recordUncertainBroadcast,
  rheaSwapTransactionMonitor,
  withZcashAccountOperation,
  zcashTransactionAccountRuntime
}: Dependencies) {
  return {
    'network/sync|progress|'(message, _sender, _sendResponse) {
      syncScheduler.applySyncProgressMessage(message)
      return false
    },
    'network/sync|rpc-changed|'(_message, _sender, sendResponse) {
      waitForHydration()
        .then(() =>
          accountContextTransition.runActiveOperation(() =>
            backgroundZcashWalletRuntime.applyRpcEndpointChange()
          )
        )
        .then(() => {
          syncScheduler.onRequestSync()
          sendResponse({ success: true })
        })
        .catch(error => sendResponse({ error: error.message }))
      return true
    },
    'network/sync|state|'(message, _sender, sendResponse) {
      const { currentWalletId, currentAccountId } = useWalletStore.getState()
      const wid = message.walletId || currentWalletId
      const aid = message.accountId || currentAccountId
      sendResponse(syncScheduler.getSyncState(wid, aid))
      return true
    },
    'network/sync|abort|'(message, _sender, sendResponse) {
      syncScheduler.abortSync(message.walletId)
      sendResponse({ success: true })
      return true
    },
    'network/sync|start|'(_message, _sender, sendResponse) {
      rehydrateWalletStore()
        .catch(() => {})
        .then(() => syncScheduler.onRequestSync())
        .catch(console.warn)
      sendResponse({ success: true })
      return true
    },
    'network/sync|tx|'(message, _sender, sendResponse) {
      // Execute Zcash on-chain tx in background - survives popup close
      void handleBackgroundZcashTx(message, {
        ...zcashTransactionAccountRuntime,
        withAccountOperation: withZcashAccountOperation,
        getConfidentialFundingCoordinator: () => multichainRuntime.confidentialFundingCoordinator,
        rheaMonitoringEnabled: Boolean(rheaSwapTransactionMonitor),
        recordUncertainBroadcast
      }).catch(console.warn)
      sendResponse({ success: true })
      return true
    }
  } satisfies MessageHandlers
}
