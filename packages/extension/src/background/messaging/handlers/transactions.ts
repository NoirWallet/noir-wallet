import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { getZcashAccountScopes, rheaSignedRecoveryJobs } from '../../bootstrap/startup'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { transactionMonitor } from '../../transactions/transaction-monitor'
import { zcashTxMonitor } from '../../chains/zcash/zcash-tx-monitor'
import { useWalletStore } from '@/store/wallet-store'
import { transactionRecorder } from '../../transactions/transaction-recorder'
import { buildAccountKey, type AccountScope } from '@/core/wallet/account-scope'
import { accountContextTransition } from '../../account/account-context-transition'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleStartTransactionMonitor: RuntimeHandler = (message, _sender, sendResponse) => {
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
}

const handleStopTransactionMonitor: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!(message.type === 'STOP_TRANSACTION_MONITOR' && message.depositAddress)) return false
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
}

const handleStartZcashTxMonitor: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!(message.type === 'START_ZCASH_TX_MONITOR' && message.tx)) return false
  zcashTxMonitor.addTransaction(message.tx).catch(console.warn)
  sendResponse({ success: true })
  return true
}

const handleRecheckPendingTransactions: RuntimeHandler = (message, _sender, sendResponse) => {
  const { currentNetwork, currentWalletId, currentAccountId, wallets } = useWalletStore.getState()
  const currentWallet = wallets.find(wallet => wallet.id === currentWalletId)
  const currentAccountKey =
    currentWalletId && currentAccountId
      ? buildAccountKey(currentNetwork, currentWalletId, currentAccountId)
      : null
  const accountScope: AccountScope | null =
    currentWalletId &&
    currentAccountId &&
    message.accountKey === currentAccountKey &&
    currentAccountKey &&
    currentWallet?.accounts.some(account => account.id === currentAccountId)
      ? { accountKey: currentAccountKey, walletId: currentWalletId, accountId: currentAccountId }
      : null
  void Promise.allSettled([
    accountScope && currentNetwork === 'mainnet'
      ? transactionMonitor
          .restorePendingWithdrawals([accountScope])
          .then(() => transactionMonitor.recheckNow())
      : transactionMonitor.recheckNow(),
    accountScope
      ? zcashTxMonitor
          .restoreStuckWithdrawals([accountScope])
          .then(() => zcashTxMonitor.recheckNow())
      : zcashTxMonitor.recheckNow(),
    Promise.all(rheaSignedRecoveryJobs().map(recover => recover())).then(
      () => backgroundServices.rheaSwapTransactionMonitor?.recheckNow() ?? false
    )
  ]).then(results => {
    for (const result of results) {
      if (result.status === 'rejected') {
        console.warn('[Transaction Monitor] Foreground recheck failed:', result.reason)
      }
    }
    const rheaResult = results[2]
    sendResponse({
      success: results.every(result => result.status === 'fulfilled'),
      rheaPending: rheaResult.status === 'fulfilled' ? rheaResult.value : true
    })
  })
  return true
}

const handleRecheckFastPendingTransactions: RuntimeHandler = (message, _sender, sendResponse) => {
  const evmOnly = message.family === 'evm'
  const monitors = evmOnly
    ? [backgroundState.evmTransactionMonitor?.handleAlarm() ?? Promise.resolve(null)]
    : [
        backgroundState.evmTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
        backgroundState.solanaTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
        backgroundState.nearTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
        backgroundState.nearIntentsTransactionMonitor?.handleAlarm() ?? Promise.resolve(null)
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
}

const handleGetTransactionHistory: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundZcashWalletRuntime
    .getTransactionHistory(message.walletId, message.accountId)
    .then(history => sendResponse(history))
    .catch(() => sendResponse([]))
  return true
}

const handleAddTransaction: RuntimeHandler = (message, _sender, sendResponse) => {
  const { accountKey, transaction } = message
  transactionRecorder
    .addTransaction({ accountKey, transaction })
    .then(tx => sendResponse({ success: true, transaction: tx }))
    .catch(err => sendResponse({ success: false, error: err.message }))
  return true
}

const handleUpdateTransaction: RuntimeHandler = (message, _sender, sendResponse) => {
  const { accountKey, transactionId, updates } = message
  transactionRecorder
    .updateTransaction(accountKey, transactionId, updates, {
      onlyIfUnsubmitted: updates.status === 'failed'
    })
    .then(() => sendResponse({ success: true }))
    .catch(err => sendResponse({ success: false, error: err.message }))
  return true
}

const handleMarkZcashTransactionNotified: RuntimeHandler = (message, _sender, sendResponse) => {
  const { accountKey, transactionId, status } = message
  void backgroundServices.multichainStartupReady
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

export const transactionsHandlers: RuntimeHandlerMap = {
  START_TRANSACTION_MONITOR: handleStartTransactionMonitor,
  STOP_TRANSACTION_MONITOR: handleStopTransactionMonitor,
  START_ZCASH_TX_MONITOR: handleStartZcashTxMonitor,
  RECHECK_PENDING_TRANSACTIONS: handleRecheckPendingTransactions,
  RECHECK_FAST_PENDING_TRANSACTIONS: handleRecheckFastPendingTransactions,
  GET_TRANSACTION_HISTORY: handleGetTransactionHistory,
  ADD_TRANSACTION: handleAddTransaction,
  UPDATE_TRANSACTION: handleUpdateTransaction,
  MARK_ZCASH_TRANSACTION_NOTIFIED: handleMarkZcashTransactionNotified
}
