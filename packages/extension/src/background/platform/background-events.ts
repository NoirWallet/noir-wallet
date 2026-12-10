import {
  handleAnalyticsAlarm,
  ANALYTICS_OUTBOX_ALARM,
  ANALYTICS_EVENTS,
  trackEvent
} from '@/background/analytics/reporter'
import { COMBINED_EVM_SWAP_ALARM } from '@/services/swap/background/combined-evm-swap'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { SecureStorage } from '@/core/wallet/secure-storage'
import { zcashTxMonitor } from '@/background/transactions/zcash-tx-monitor'
import { formatLogError, logger } from '@/lib/logger'
import { ACTIVITY_RECEIPTS_ALARM } from '@/background/activity/activity-notifications'
import { useWalletStore } from '@/store/wallet-store'
import {
  handleForegroundZcashProbe,
  handleWalletBalanceSyncAlarm,
  runPeriodicBalanceSync
} from '@/background/wallet/balance-sync-runtime'
import { SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import { WALLET_AUTO_LOCK_ALARM } from '@/background/wallet/auto-lock'
import { credentialSession } from '@/background/wallet/credentials/credential-session'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { EVM_TRANSACTION_MONITOR_ALARM } from '@/background/transactions/evm-transaction-monitor'
import { CONFIDENTIAL_FUNDING_MONITOR_ALARM } from '@/services/shield/providers/near-confidential/background/factory'
import { BITCOIN_TRANSACTION_MONITOR_ALARM } from '@/background/transactions/bitcoin-transaction-monitor'
import {
  NEAR_TRANSACTION_MONITOR_ALARM,
  SOLANA_TRANSACTION_MONITOR_ALARM
} from '@/core/transactions/monitor-alarms'
import { ASSET_PRICE_ALARM, ASSET_PRICE_PORT } from '@/core/prices/asset-price-channel'
import {
  backgroundSwapTokenCatalog,
  SWAP_CATALOG_REFRESH_ALARM
} from '@/services/swap/background/token-catalog'
import { RPC_REGISTRY_CACHE_KEY } from '@/infrastructure/chains/rpc-endpoints'

interface Dependencies {
  readonly activityNotifications: import('@/background/activity/activity-notifications').ActivityNotifications
  readonly applyRefreshedZcashRpcPool: (fromStorage?: boolean) => Promise<void>
  readonly assetPriceStore: Promise<import('@/store/price/background').AssetPriceStore>
  readonly backgroundAutoLock: import('@/background/wallet/auto-lock').AutoLockCoordinator
  readonly balanceStore: import('@/store/balance/background').BalanceStore
  readonly combinedEvmSwap: import('@/services/swap/background/combined-evm-swap').CombinedEvmSwap
  readonly crossChainMonitors: {
    init: () => Promise<void>
    restoreStuckWithdrawMonitors: (
      accountScopes: import('@/core/wallet/account-scope').AccountScope[],
      ready: Promise<void>
    ) => Promise<void>
    handleAlarm: (name: string) => boolean
    recheckPending: (requestedKey: unknown) => Promise<{ success: boolean; rheaPending: boolean }>
  }
  readonly multichainRuntime: import('@/background/network/multichain-runtime').BackgroundMultichainRuntime
  readonly multichainStartupReady: Promise<void>
  readonly NETWORK_MODE_RESTART_ALARM: string
  networkRestartRequired: boolean
  readonly refreshIntentsProtocolAssets: (force?: boolean) => Promise<void>
  readonly runtimeNetworkReady: Promise<import('@/types/wallet').Network>
  readonly silentInitializeWasm: () => Promise<void>
  readonly walletSessionLifecycle: import('@/background/wallet/session-lifecycle').WalletSessionLifecycle
}

export interface BackgroundEventRegistrars {
  readonly onNotificationClicked: typeof chrome.notifications.onClicked.addListener
  readonly onInstalled: typeof chrome.runtime.onInstalled.addListener
  readonly onSuspend?: typeof chrome.runtime.onSuspend.addListener
  readonly onStartup: typeof chrome.runtime.onStartup.addListener
  readonly onForegroundConnect: typeof chrome.runtime.onConnect.addListener
  readonly onPortConnect: typeof chrome.runtime.onConnect.addListener
  readonly onAlarm: typeof chrome.alarms.onAlarm.addListener
  readonly onStorageChanged: typeof chrome.storage.onChanged.addListener
  readonly onMessage: typeof chrome.runtime.onMessage.addListener
}

export function createBackgroundEvents(deps: Dependencies) {
  function onNotificationClicked(): Parameters<
    BackgroundEventRegistrars['onNotificationClicked']
  >[0] {
    return id => {
      void deps.activityNotifications.open(id).catch(() => {})
    }
  }

  function onInstalled(): Parameters<BackgroundEventRegistrars['onInstalled']>[0] {
    return details => {
      if (details.reason === 'install') {
        trackEvent(ANALYTICS_EVENTS.EXTENSION_INSTALLED)
      } else if (details.reason === 'update') {
        trackEvent(ANALYTICS_EVENTS.EXTENSION_UPDATED, {
          params: { previous_version: details.previousVersion }
        })
      }

      if (details.reason === 'install' || details.reason === 'update') {
        deps.silentInitializeWasm().catch(console.warn)
      }
    }
  }

  function onStartup(): Parameters<BackgroundEventRegistrars['onStartup']>[0] {
    return () => {
      deps.silentInitializeWasm().then(runPeriodicBalanceSync).catch(console.warn)
    }
  }

  function onForegroundConnect(): Parameters<BackgroundEventRegistrars['onForegroundConnect']>[0] {
    return handleForegroundZcashProbe
  }

  function onPortConnect(): Parameters<BackgroundEventRegistrars['onPortConnect']>[0] {
    return port => {
      if (deps.balanceStore.attach(port)) return
      if (port.name !== ASSET_PRICE_PORT) return
      if (
        !port.sender ||
        getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
      ) {
        port.disconnect()
        return
      }
      let disconnected = false
      port.onDisconnect.addListener(() => {
        disconnected = true
      })
      void deps.assetPriceStore
        .then(store => {
          if (!disconnected) store.attach(port)
        })
        .catch(() => {
          if (!disconnected) port.disconnect()
        })
    }
  }

  function onAlarm(): Parameters<BackgroundEventRegistrars['onAlarm']>[0] {
    return alarm => {
      if (deps.balanceStore.onAlarm(alarm.name)) return
      if (alarm.name === ASSET_PRICE_ALARM) {
        void deps.assetPriceStore.then(store => store.onAlarm()).catch(() => {})
        return
      }
      if (alarm.name === COMBINED_EVM_SWAP_ALARM) {
        void deps.multichainStartupReady.then(() => deps.combinedEvmSwap.poll()).catch(() => {})
        return
      }
      if (alarm.name === ANALYTICS_OUTBOX_ALARM) {
        void handleAnalyticsAlarm(alarm.name).catch(() => {})
        return
      }
      if (alarm.name === deps.NETWORK_MODE_RESTART_ALARM) {
        void chrome.alarms
          .clear(deps.NETWORK_MODE_RESTART_ALARM)
          .finally(() => chrome.runtime.reload())
        return
      }
      void deps.runtimeNetworkReady
        .then(() => {
          if (alarm.name === SWAP_CATALOG_REFRESH_ALARM) {
            if (DEFAULT_NETWORK === 'mainnet') {
              void backgroundSwapTokenCatalog.refresh().catch(() => {})
              void deps.refreshIntentsProtocolAssets().catch(() => {})
            } else {
              void chrome.alarms.clear(SWAP_CATALOG_REFRESH_ALARM)
            }
          }
          if (alarm.name === WALLET_AUTO_LOCK_ALARM) {
            deps.backgroundAutoLock.reconcile().catch(error => {
              console.warn('[Background] Auto-lock reconciliation failed:', error)
            })
          }
          if (deps.crossChainMonitors.handleAlarm(alarm.name)) return
          if (alarm.name === 'zcash-tx-monitor-alarm') {
            zcashTxMonitor.handleAlarm().catch(console.warn)
          }
          if (alarm.name === EVM_TRANSACTION_MONITOR_ALARM) {
            deps.multichainRuntime.evmTransactionMonitor?.handleAlarm().catch(error => {
              console.warn('[EVM Transaction Monitor] Poll failed:', error)
            })
          }
          if (alarm.name === BITCOIN_TRANSACTION_MONITOR_ALARM) {
            deps.multichainRuntime.bitcoinTransactionMonitor?.handleAlarm().catch(error => {
              const { currentWalletId, currentAccountId } = useWalletStore.getState()
              logger.warn(
                `Bitcoin transaction monitor failed: ${formatLogError(error)}`,
                currentWalletId ?? undefined,
                currentAccountId ?? undefined
              )
            })
          }
          if (alarm.name === SOLANA_TRANSACTION_MONITOR_ALARM) {
            deps.multichainRuntime.solanaTransactionMonitor?.handleAlarm().catch(error => {
              console.warn('[Solana Transaction Monitor] Poll failed:', error)
            })
          }
          if (alarm.name === NEAR_TRANSACTION_MONITOR_ALARM) {
            deps.multichainRuntime.nearTransactionMonitor?.handleAlarm().catch(error => {
              console.warn('[NEAR Transaction Monitor] Poll failed:', error)
            })
          }
          if (alarm.name === CONFIDENTIAL_FUNDING_MONITOR_ALARM) {
            deps.multichainRuntime.confidentialFundingCoordinator?.resumeAll().catch(error => {
              console.warn('[Confidential Funding Monitor] Poll failed:', error)
            })
          }
          if (alarm.name === ACTIVITY_RECEIPTS_ALARM) {
            void deps.multichainStartupReady
              .then(() => deps.activityNotifications.refreshReceipts())
              .catch(error => {
                console.warn(
                  '[Activity] Receipt check failed:',
                  error instanceof Error ? error.name : 'UnknownError'
                )
              })
          }
          handleWalletBalanceSyncAlarm(alarm.name)
        })
        .catch(error => {
          console.warn('[Background] Alarm skipped because network initialization failed:', error)
        })
    }
  }

  function onStorageChanged(): Parameters<BackgroundEventRegistrars['onStorageChanged']>[0] {
    return (changes, areaName) => {
      if (areaName === 'local' && changes[RPC_REGISTRY_CACHE_KEY]?.newValue !== undefined) {
        void deps.applyRefreshedZcashRpcPool(true).catch(error => {
          console.warn('[Background] RPC registry reload failed:', error)
        })
      }
      if (
        areaName === 'session' &&
        (changes.session_password?.newValue !== undefined ||
          changes.session_key_material?.newValue !== undefined)
      ) {
        deps.walletSessionLifecycle.lock().catch(error => {
          console.warn('[Background] Failed to reject legacy session credentials:', error)
        })
        return
      }
      if (
        areaName === 'local' &&
        (Object.prototype.hasOwnProperty.call(changes, SecureStorage.LAST_ACTIVITY_KEY) ||
          Object.prototype.hasOwnProperty.call(changes, SETTINGS_STORAGE_KEY))
      ) {
        const activity = changes[SecureStorage.LAST_ACTIVITY_KEY]?.newValue
        if (typeof activity === 'number' && Number.isSafeInteger(activity) && activity >= 0) {
          credentialSession.touch(activity).catch(error => {
            console.warn('[Background] Credential session activity update failed:', error)
          })
        }
        deps.backgroundAutoLock.reconcile().catch(error => {
          console.warn('[Background] Auto-lock scheduling failed:', error)
        })
        if (Object.prototype.hasOwnProperty.call(changes, SETTINGS_STORAGE_KEY)) {
          if (deps.networkRestartRequired) return
          deps.multichainRuntime.scheduleReload().catch(error => {
            console.warn('[Multichain Runtime] Settings reload failed:', error)
          })
        }
      }
    }
  }

  return {
    onNotificationClicked,
    onInstalled,
    onStartup,
    onForegroundConnect,
    onPortConnect,
    onAlarm,
    onStorageChanged
  }
}
