import { buildAccountKey, type AccountScope } from '@/core/wallet/account-scope'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import { zcashTxMonitor } from './zcash-tx-monitor'
import {
  NEAR_INTENTS_TRANSACTION_MONITOR_ALARM,
  type BackgroundNearIntentsTransactionMonitor
} from '@/services/swap/providers/near-intents/background/transaction-monitor'
import {
  RHEA_SWAP_TRANSACTION_MONITOR_ALARM,
  recoverSignedRheaSwaps,
  recoverSignedRheaSwapsAndPoll,
  scheduleRheaSwapTransactionMonitorRetry,
  type RheaSwapTransactionMonitor
} from '@/services/swap/providers/rhea/background/transaction-monitor'
import { INTENTS_PROGRESS_MONITOR_ALARM, transactionMonitor } from './transaction-monitor'

export function createCrossChainMonitorRuntime(deps: {
  rhea: RheaSwapTransactionMonitor | null
  nearIntents: () => BackgroundNearIntentsTransactionMonitor | null
  initSolana: () => Promise<unknown> | undefined
  initNear: () => Promise<unknown> | undefined
  refreshProtocolAssets: () => Promise<void>
  signedRecoveries: Parameters<typeof recoverSignedRheaSwaps>[0]
}) {
  async function init() {
    // Solana and NEAR recovery acquire the account operation lock themselves.
    await Promise.all([
      DEFAULT_NETWORK === 'mainnet'
        ? transactionMonitor.init()
        : chrome.alarms.clear(INTENTS_PROGRESS_MONITOR_ALARM).then(() => undefined),
      zcashTxMonitor.init(),
      deps.initSolana(),
      deps.initNear(),
      deps.rhea?.init().catch(error => {
        console.warn('[RHEA Swap Monitor] Startup poll failed:', error)
      }) ?? Promise.resolve()
    ])
    if (await recoverSignedRheaSwaps(deps.signedRecoveries)) {
      await scheduleRheaSwapTransactionMonitorRetry().catch(error => {
        console.warn('[RHEA Swap Monitor] Could not schedule signed recovery retry:', error)
      })
    }
    void deps.refreshProtocolAssets().catch(error => {
      console.warn('[Intents assets] Protocol token catalog is unavailable', error)
    })
    await deps.nearIntents()?.init()
  }

  async function restoreStuckWithdrawMonitors(accountScopes: AccountScope[], ready: Promise<void>) {
    if (accountScopes.length > 0) {
      await Promise.all([
        DEFAULT_NETWORK === 'mainnet'
          ? transactionMonitor.restorePendingWithdrawals(accountScopes)
          : Promise.resolve(),
        zcashTxMonitor.restoreStuckWithdrawals(accountScopes),
        ready.then(() => deps.rhea?.restorePendingZcashSwaps(accountScopes))
      ])
    }
  }

  function handleAlarm(name: string): boolean {
    switch (name) {
      case INTENTS_PROGRESS_MONITOR_ALARM:
        if (DEFAULT_NETWORK === 'mainnet') transactionMonitor.handleAlarm().catch(console.warn)
        else void chrome.alarms.clear(INTENTS_PROGRESS_MONITOR_ALARM)
        return true
      case NEAR_INTENTS_TRANSACTION_MONITOR_ALARM:
        deps
          .nearIntents()
          ?.handleAlarm()
          .catch(error => console.warn('[Near Intents Transaction Monitor] Poll failed:', error))
        return true
      case RHEA_SWAP_TRANSACTION_MONITOR_ALARM:
        void recoverSignedRheaSwapsAndPoll(deps.signedRecoveries, deps.rhea).catch(error =>
          console.warn('[RHEA Swap Monitor] Poll failed:', error)
        )
        return true
      default:
        return false
    }
  }

  function recheckPending(requestedKey: unknown) {
    const { currentNetwork, currentWalletId, currentAccountId, wallets } = useWalletStore.getState()
    const currentWallet = wallets.find(wallet => wallet.id === currentWalletId)
    const currentAccountKey =
      currentWalletId && currentAccountId
        ? buildAccountKey(currentNetwork, currentWalletId, currentAccountId)
        : null
    const accountScope: AccountScope | null =
      currentWalletId &&
      currentAccountId &&
      requestedKey === currentAccountKey &&
      currentAccountKey &&
      currentWallet?.accounts.some(account => account.id === currentAccountId)
        ? { accountKey: currentAccountKey, walletId: currentWalletId, accountId: currentAccountId }
        : null
    return Promise.allSettled([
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
      Promise.all(deps.signedRecoveries.map(job => job.recover())).then(
        () => deps.rhea?.recheckNow() ?? false
      )
    ]).then(results => {
      for (const result of results) {
        if (result.status === 'rejected') {
          console.warn('[Transaction Monitor] Foreground recheck failed:', result.reason)
        }
      }
      const rheaResult = results[2]
      return {
        success: results.every(result => result.status === 'fulfilled'),
        rheaPending: rheaResult.status === 'fulfilled' ? rheaResult.value : true
      }
    })
  }

  return { init, restoreStuckWithdrawMonitors, handleAlarm, recheckPending }
}
