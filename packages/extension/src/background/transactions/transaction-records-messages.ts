import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { resolveActiveEvmNetworkConfig } from '@/core/chains/evm-runtime-config'
import { credentialSession } from '../wallet/credentials/credential-session'
import { transactionMonitor } from './transaction-monitor'
import { zcashTxMonitor } from './zcash-tx-monitor'
import { backgroundZcashWalletRuntime } from '../wallet/zcash-wallet-runtime'
import { transactionRecorder } from './transaction-recorder'
import { accountContextTransition } from '../wallet/account-context-transition'
import type { MessageHandlers } from '../message-dispatch'
import type { AccountScope } from '@/core/wallet/account-scope'
import type { BackgroundMultichainRuntime } from '../network/multichain-runtime'
import type { ChainEndpointSettingsCoordinator } from '../network/chain-endpoint-settings'
import type { WalletSessionLifecycle } from '../wallet/session-lifecycle'
import type { createCrossChainMonitorRuntime } from './cross-chain-monitor-runtime'
import type { RheaSwapTransactionMonitor } from '@/services/swap/providers/rhea/background/transaction-monitor'

interface Dependencies {
  chainEndpointSettingsCoordinator: Pick<ChainEndpointSettingsCoordinator, 'read'>
  crossChainMonitors: Pick<ReturnType<typeof createCrossChainMonitorRuntime>, 'recheckPending'>
  getZcashAccountScopes: () => readonly AccountScope[]
  multichainRuntime: Pick<
    BackgroundMultichainRuntime,
    | 'evmTransferRouter'
    | 'evmTransactionMonitor'
    | 'solanaTransactionMonitor'
    | 'nearTransactionMonitor'
    | 'nearIntentsTransactionMonitor'
  >
  multichainStartupReady: Promise<void>
  getNetworkRestartRequired: () => boolean
  rheaSwapTransactionMonitor: Pick<RheaSwapTransactionMonitor, 'add'> | null
  walletSessionLifecycle: Pick<WalletSessionLifecycle, 'isLockCleanupPending'>
}

export function createTransactionRecordHandlers({
  chainEndpointSettingsCoordinator,
  crossChainMonitors,
  getZcashAccountScopes,
  multichainRuntime,
  multichainStartupReady,
  getNetworkRestartRequired,
  rheaSwapTransactionMonitor,
  walletSessionLifecycle
}: Dependencies) {
  return {
    CLEAR_EVM_ACTIVITY(message, _sender, sendResponse) {
      void Promise.resolve()
        .then(async () => {
          if (!multichainRuntime.evmTransferRouter) throw new Error('EVM transfers are unavailable')
          const count = await multichainRuntime.evmTransferRouter.clearActivity(
            message.chainId as string,
            {
              keyDomainId: parseKeyDomainId(message.walletId),
              accountId: parseAccountId(message.accountId)
            },
            async () => {
              const settings = await chainEndpointSettingsCoordinator.read()
              if (
                getNetworkRestartRequired() ||
                message.networkMode !== DEFAULT_NETWORK ||
                walletSessionLifecycle.isLockCleanupPending ||
                resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings).chainId !==
                  message.chainId ||
                !(await credentialSession.hasUnlockSession())
              ) {
                throw new Error('The wallet is locked or the active network changed')
              }
            }
          )
          if (count > 0)
            void chrome.runtime.sendMessage({ type: 'TRANSACTION_UPDATED' }).catch(() => {})
          sendResponse({ result: count })
        })
        .catch(() =>
          sendResponse({
            error: 'Could not clear activity. Check the account and network and try again.'
          })
        )
      return true
    },
    START_TRANSACTION_MONITOR(message, _sender, sendResponse) {
      transactionMonitor
        .addTransaction(message.swap)
        .then(() => sendResponse({ success: true }))
        .catch(err =>
          sendResponse({
            success: false,
            error: err instanceof Error ? err.message : 'Failed to start transaction monitor'
          })
        )
      return true
    },
    START_RHEA_SWAP_MONITOR(message, _sender, sendResponse) {
      if (!rheaSwapTransactionMonitor) {
        sendResponse({ success: false, error: 'RHEA Swap monitor is unavailable' })
        return true
      }
      rheaSwapTransactionMonitor
        .add(message.transaction)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to start RHEA Swap monitor'
          })
        )
      return true
    },
    STOP_TRANSACTION_MONITOR(message, _sender, sendResponse) {
      if (!message.depositAddress) return false
      transactionMonitor
        .removeTransaction(message.depositAddress)
        .then(() => sendResponse({ success: true }))
        .catch(err =>
          sendResponse({
            success: false,
            error: err instanceof Error ? err.message : 'Failed to stop transaction monitor'
          })
        )
      return true
    },
    START_ZCASH_TX_MONITOR(message, _sender, sendResponse) {
      if (!message.tx) return false
      zcashTxMonitor.addTransaction(message.tx).catch(console.warn)
      sendResponse({ success: true })
      return true
    },
    RECHECK_PENDING_TRANSACTIONS(message, _sender, sendResponse) {
      void crossChainMonitors.recheckPending(message.accountKey).then(sendResponse)
      return true
    },
    RECHECK_FAST_PENDING_TRANSACTIONS(message, _sender, sendResponse) {
      const evmOnly = message.family === 'evm'
      const monitors = evmOnly
        ? [multichainRuntime.evmTransactionMonitor?.handleAlarm() ?? Promise.resolve(null)]
        : [
            multichainRuntime.evmTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
            multichainRuntime.solanaTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
            multichainRuntime.nearTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
            multichainRuntime.nearIntentsTransactionMonitor?.handleAlarm() ?? Promise.resolve(null)
          ]
      void Promise.allSettled(monitors).then(async results => {
        for (const result of results) {
          if (result.status === 'rejected') {
            console.warn('[Transaction Monitor] Fast foreground recheck failed:', result.reason)
          }
        }

        sendResponse({ success: results.every(result => result.status === 'fulfilled') })
      })
      return true
    },
    GET_TRANSACTION_HISTORY(message, _sender, sendResponse) {
      backgroundZcashWalletRuntime
        .getTransactionHistory(message.walletId, message.accountId)
        .then(history => sendResponse(history))
        .catch(() => sendResponse([]))
      return true
    },
    ADD_TRANSACTION(message, _sender, sendResponse) {
      const { accountKey, transaction } = message
      transactionRecorder
        .addTransaction({ accountKey, transaction })
        .then(tx => sendResponse({ success: true, transaction: tx }))
        .catch(err => sendResponse({ success: false, error: err.message }))
      return true
    },
    UPDATE_TRANSACTION(message, _sender, sendResponse) {
      const { accountKey, transactionId, updates } = message
      transactionRecorder
        .updateTransaction(accountKey, transactionId, updates, {
          onlyIfUnsubmitted: updates.status === 'failed'
        })
        .then(() => sendResponse({ success: true }))
        .catch(err => sendResponse({ success: false, error: err.message }))
      return true
    },
    MARK_ZCASH_TRANSACTION_NOTIFIED(message, _sender, sendResponse) {
      const { accountKey, transactionId, status } = message
      void multichainStartupReady
        .then(() =>
          accountContextTransition.runActiveOperation(async () => {
            if (!getZcashAccountScopes().some(scope => scope.accountKey === accountKey)) {
              return { newlyNotified: false }
            }
            return transactionRecorder.markTerminalNotified(accountKey, transactionId, status)
          })
        )
        .then(result => sendResponse({ success: true, ...result }))
        .catch(() => sendResponse({ success: false }))
      return true
    }
  } satisfies MessageHandlers
}
