import { FOREGROUND_ZCASH_PROBE_PORT } from '@/config/extension'
import { WALLET_CONFIG } from '@/config/wallet'
import { ASSET_PRICE_ALARM, ASSET_PRICE_PORT } from '@/core/prices/asset-price-channel'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { CREDENTIAL_SESSION_DESCRIPTOR_KEY } from '@/core/wallet/credential-session-state'
import { RPC_REGISTRY_CACHE_KEY } from '@/infrastructure/chains/rpc-endpoints'
import { lightwalletd } from '@/infrastructure/chains/zcash/lightwalletd-client'
import { formatLogError, logger } from '@/lib/logger'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { DEFAULT_NETWORK, getNetworkConfig, getZcashRpcPoolKey } from '@/lib/runtime-network'
import { hasWalletDb } from '@/lib/indexed-db'
import { syncJobStore } from '@/lib/sync-job-store'
import { SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import { WALLET_STATE_KEY } from '@/lib/wallet-metadata-storage'
import { invalidateVotingDrafts } from '@/infrastructure/persistence/voting-draft'
import { useAccountDataStore, waitForAccountDataHydration } from '@/store/account-data-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import { resumeNearAccessKeyWork } from '../chains/near/near-access-key-messages'
import { resumeNearAccountCreation } from '../chains/near/near-account-messages'
import { BITCOIN_TRANSACTION_MONITOR_ALARM } from '../chains/bitcoin/bitcoin-transaction-monitor'
import { EVM_TRANSACTION_MONITOR_ALARM } from '../chains/evm/evm-transaction-monitor'
import { refreshZcashReceiveConfirmations } from '../chains/zcash/zcash-receive-confirmations'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { zcashTxMonitor } from '../chains/zcash/zcash-tx-monitor'
import {
  NEAR_TRANSACTION_MONITOR_ALARM,
  SOLANA_TRANSACTION_MONITOR_ALARM
} from '../chains/native/native-transaction-monitor'
import { CONFIDENTIAL_FUNDING_MONITOR_ALARM } from '../confidential/confidential-funding'
import { GAS_STATION_FUNDING_ALARM } from '../gas-station/gas-station-funding-coordinator'
import { refreshManagedBroadcastNodes } from '../settings/zero-indexer-runtime'
import { COMBINED_EVM_SWAP_ALARM } from '../swap/combined-evm-swap'
import { NEAR_INTENTS_TRANSACTION_MONITOR_ALARM } from '../swap/near-intents-transaction-monitor'
import {
  RHEA_SWAP_TRANSACTION_MONITOR_ALARM,
  recoverSignedRheaSwapsAndPoll
} from '../swap/rhea/rhea-swap-transaction-monitor'
import { SYNC_KEEPALIVE_ALARM, syncScheduler } from '../sync/sync-scheduler'
import { getPeriodicSyncGap } from '../sync/passive-sync-policy'
import { TASK_FUNDING_LOOP_ALARM } from '../task/task-funding'
import { transactionMonitor } from '../transactions/transaction-monitor'
import { WALLET_AUTO_LOCK_ALARM } from '../wallet/auto-lock'
import { credentialSession } from '../wallet/credential-session'
import { handleWalletLock } from '../wallet/session-transitions'
import { backgroundState, runtimeNetworkReady } from './runtime-state'
import { backgroundServices } from './services'
import { BALANCE_SYNC_ALARM, mempool, NETWORK_MODE_RESTART_ALARM } from './context'
import { scheduleMultichainRuntimeReload } from './multichain-runtime'
import {
  applyRefreshedZcashRpcPool,
  ensureBalanceSyncAlarm,
  rheaSignedRecoveryJobs,
  silentInitializeWasm
} from './startup'

async function checkOffscreenHealth(): Promise<void> {
  if (!chrome.offscreen?.hasDocument) return
  try {
    const alive = await chrome.offscreen.hasDocument()
    if (!alive) {
      console.warn(
        '%c[Background] Offscreen Document disappeared during sync!',
        'background: #FF4444; color: #fff; font-weight: bold; padding: 4px 8px; border-radius: 4px;'
      )
    }
  } catch (err) {
    console.warn('[Background] Offscreen health check error:', err)
  }
}

async function requestPeriodicBalanceSync(
  homeSignal?: AbortSignal
): Promise<'scheduled' | 'idle' | 'skipped' | 'probe-failed'> {
  if (
    backgroundState.walletLockCleanupPending ||
    homeSignal?.aborted ||
    syncScheduler.isRunning() ||
    syncScheduler.isTxPaused()
  )
    return 'skipped'
  await Promise.all([rehydrateWalletStore(), waitForAccountDataHydration()])
  const { currentWalletId, currentNetwork, currentAccountId } = useWalletStore.getState()
  if (!currentWalletId || homeSignal?.aborted) return 'skipped'
  const currentAccount = currentAccountId
    ? useWalletStore.getState().getAccount(currentWalletId, currentAccountId)
    : null
  if (!currentAccount || !isAccountNetworkEnabled(currentAccount, currentNetwork, 'zcash')) {
    return 'skipped'
  }

  const rpcConfig = getNetworkConfig(currentNetwork)
  const rpcPoolKey = getZcashRpcPoolKey(rpcConfig)
  const isCurrent = () => {
    const state = useWalletStore.getState()
    const account = state.getAccount(currentWalletId, currentAccount.id)
    return (
      !backgroundState.walletLockCleanupPending &&
      !homeSignal?.aborted &&
      !syncScheduler.isRunning() &&
      !syncScheduler.isTxPaused() &&
      state.currentNetwork === currentNetwork &&
      state.currentWalletId === currentWalletId &&
      state.currentAccountId === currentAccountId &&
      getZcashRpcPoolKey(getNetworkConfig(currentNetwork)) === rpcPoolKey &&
      !!account &&
      isAccountNetworkEnabled(account, currentNetwork, 'zcash')
    )
  }
  const probeKey = `zcash-tip-probe:${currentNetwork}:${currentWalletId}`
  const [hasUnlockSession, snapshot, job, stored] = await Promise.all([
    credentialSession.hasUnlockSession(),
    hasWalletDb(`${currentNetwork}_${currentWalletId}`),
    syncJobStore.get(currentWalletId, currentNetwork),
    chrome.storage.session.get(probeKey)
  ])
  if (!isCurrent() || (!hasUnlockSession && homeSignal)) return 'skipped'
  const scannedHeight = () =>
    useAccountDataStore.getState().getWalletSyncState(currentNetwork, currentWalletId).currentHeight
  const now = Date.now()
  const minGap = await getPeriodicSyncGap({
    isWalletLocked: !hasUnlockSession,
    hasPersistedSnapshot: snapshot,
    job,
    currentHeight: scannedHeight(),
    lastProbe: stored[probeKey],
    now,
    hasActiveTransactions: () =>
      zcashTxMonitor.hasActiveTransactions(
        currentNetwork,
        currentWalletId,
        scannedHeight(),
        now,
        hasUnlockSession
      )
  })
  if (!isCurrent() || minGap === null) return 'skipped'
  let networkHeight: number
  try {
    networkHeight = await lightwalletd(rpcConfig).getLatestBlockHeight(
      WALLET_CONFIG.SYNC.TARGET_BLOCK_INTERVAL_MS
    )
  } catch {
    return isCurrent() ? 'probe-failed' : 'skipped'
  }
  if (!isCurrent()) return 'skipped'
  if (!Number.isSafeInteger(networkHeight) || networkHeight <= 0) return 'probe-failed'
  if (networkHeight - scannedHeight() < minGap) {
    if (hasUnlockSession && minGap === 1) {
      const { balanceHeight, receiveRetry } = useAccountDataStore
        .getState()
        .getSyncState(currentNetwork, currentWalletId, currentAccount.id)
      if (receiveRetry && now < receiveRetry.until && (balanceHeight ?? 0) < scannedHeight()) {
        await backgroundZcashWalletRuntime.refreshBalances(currentWalletId, { canApply: isCurrent })
        if (!isCurrent()) return 'skipped'
      }
    }
    await chrome.storage.session.set({ [probeKey]: { height: networkHeight, observedAt: now } })
    return 'idle'
  }
  if (homeSignal && !(await credentialSession.hasUnlockSession())) return 'skipped'
  return isCurrent() && syncScheduler.requestPassiveSync() ? 'scheduled' : 'skipped'
}

async function handlePeriodicBalanceSyncAlarm(): Promise<void> {
  refreshActiveZcashReceiveConfirmations()
  const result = await requestPeriodicBalanceSync().catch(error => {
    console.warn('[Background] Periodic balance sync request failed:', error)
    return 'probe-failed' as const
  })
  if (result === 'idle' || result === 'probe-failed') {
    await ensureBalanceSyncAlarm(result === 'probe-failed').catch(error => {
      console.warn('[Background] Failed to schedule next balance sync probe:', error)
    })
  }
}

function refreshActiveZcashReceiveConfirmations(): void {
  const { currentWalletId, currentAccountId } = useWalletStore.getState()
  if (currentWalletId && currentAccountId) {
    void refreshZcashReceiveConfirmations(DEFAULT_NETWORK, currentWalletId, currentAccountId).catch(
      () => {}
    )
  }
}

export function registerLifecycleListeners(): void {
  chrome.notifications.onClicked.addListener(id => {
    void backgroundServices.activityNotifications.open(id).catch(() => {})
  })
  void backgroundServices.multichainStartupReady
    .then(() => backgroundServices.activityNotifications.initialize())
    .catch(() => {})
  void resumeNearAccountCreation()
  void resumeNearAccessKeyWork()

  chrome.runtime.onInstalled.addListener(details => {
    if (details.reason === 'install' || details.reason === 'update') {
      silentInitializeWasm().catch(console.warn)
    }
    if (details.reason === 'update') {
      void chrome.alarms.clear('activity-receipts')
      void chrome.alarms.clear('swap-token-catalog-refresh')
    }
  })

  // Service Worker activation - ensure WASM is ready
  chrome.runtime.onStartup.addListener(() => {
    silentInitializeWasm()
      .then(() => handlePeriodicBalanceSyncAlarm())
      .catch(console.warn)
  })

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== FOREGROUND_ZCASH_PROBE_PORT) return
    if (
      !port.sender ||
      getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
    ) {
      port.disconnect()
      return
    }
    const controller = new AbortController()
    port.onDisconnect.addListener(() => controller.abort())
    void requestPeriodicBalanceSync(controller.signal)
      .catch(() => {})
      .finally(() => port.disconnect())
  })

  chrome.runtime.onConnect.addListener(port => {
    if (backgroundServices.balanceStore.attach(port)) return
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
    void backgroundServices.assetPriceStore
      .then(store => {
        if (!disconnected) store.attach(port)
      })
      .catch(() => {
        if (!disconnected) port.disconnect()
      })
  })

  chrome.alarms.onAlarm.addListener(alarm => {
    if (backgroundServices.balanceStore.onAlarm(alarm.name)) return
    if (alarm.name === ASSET_PRICE_ALARM) {
      void backgroundServices.assetPriceStore.then(store => store.onAlarm()).catch(() => {})
      return
    }
    if (alarm.name === COMBINED_EVM_SWAP_ALARM) {
      void backgroundServices.multichainStartupReady
        .then(() => backgroundServices.combinedEvmSwap.poll())
        .catch(console.error)
      return
    }
    if (alarm.name === GAS_STATION_FUNDING_ALARM) {
      void backgroundServices.multichainStartupReady
        .then(() => backgroundServices.gasStationFundingCoordinator.resume())
        .catch(console.error)
      return
    }
    if (alarm.name === NETWORK_MODE_RESTART_ALARM) {
      void chrome.alarms.clear(NETWORK_MODE_RESTART_ALARM).finally(() => chrome.runtime.reload())
      return
    }
    void runtimeNetworkReady
      .then(() => {
        if (alarm.name === WALLET_AUTO_LOCK_ALARM) {
          backgroundServices.backgroundAutoLock.reconcile().catch(error => {
            console.warn('[Background] Auto-lock reconciliation failed:', error)
          })
        }
        if (alarm.name === 'transaction-monitor-alarm') {
          if (DEFAULT_NETWORK === 'mainnet') {
            transactionMonitor.handleAlarm().catch(console.warn)
          } else {
            chrome.alarms.clear('transaction-monitor-alarm')
          }
        }
        if (alarm.name === 'zcash-tx-monitor-alarm') {
          zcashTxMonitor.handleAlarm().catch(console.warn)
        }
        if (alarm.name === EVM_TRANSACTION_MONITOR_ALARM) {
          backgroundState.evmTransactionMonitor?.handleAlarm().catch(error => {
            console.warn('[EVM Transaction Monitor] Poll failed:', error)
          })
        }
        if (alarm.name === BITCOIN_TRANSACTION_MONITOR_ALARM) {
          backgroundState.bitcoinTransactionMonitor?.handleAlarm().catch(error => {
            const { currentWalletId, currentAccountId } = useWalletStore.getState()
            logger.warn(
              `Bitcoin transaction monitor failed: ${formatLogError(error)}`,
              currentWalletId ?? undefined,
              currentAccountId ?? undefined
            )
          })
        }
        if (alarm.name === SOLANA_TRANSACTION_MONITOR_ALARM) {
          backgroundState.solanaTransactionMonitor?.handleAlarm().catch(error => {
            console.warn('[Solana Transaction Monitor] Poll failed:', error)
          })
        }
        if (alarm.name === NEAR_TRANSACTION_MONITOR_ALARM) {
          backgroundState.nearTransactionMonitor?.handleAlarm().catch(error => {
            console.warn('[NEAR Transaction Monitor] Poll failed:', error)
          })
        }
        if (alarm.name === NEAR_INTENTS_TRANSACTION_MONITOR_ALARM) {
          backgroundState.nearIntentsTransactionMonitor?.handleAlarm().catch(error => {
            console.warn('[Near Intents Transaction Monitor] Poll failed:', error)
          })
        }
        if (alarm.name === RHEA_SWAP_TRANSACTION_MONITOR_ALARM) {
          void backgroundServices.multichainStartupReady
            .then(() =>
              recoverSignedRheaSwapsAndPoll(
                rheaSignedRecoveryJobs(),
                backgroundServices.rheaSwapTransactionMonitor
              )
            )
            .catch(console.error)
        }
        if (alarm.name === CONFIDENTIAL_FUNDING_MONITOR_ALARM) {
          backgroundState.confidentialFundingCoordinator?.resumeAll().catch(error => {
            console.warn('[Confidential Funding Monitor] Poll failed:', error)
          })
        }
        if (alarm.name === TASK_FUNDING_LOOP_ALARM) {
          void backgroundState.taskFundingLoopService?.tick().catch(error => {
            console.warn(
              '[Task Funding] Poll failed:',
              error instanceof Error ? error.name : 'UnknownError'
            )
          })
        }
        if (alarm.name === BALANCE_SYNC_ALARM) {
          void refreshManagedBroadcastNodes()
          void handlePeriodicBalanceSyncAlarm()
        }
        if (alarm.name === SYNC_KEEPALIVE_ALARM) {
          if (syncScheduler.isRunning()) {
            refreshActiveZcashReceiveConfirmations()
            checkOffscreenHealth().catch(err => {
              console.warn('[Background] Offscreen health check failed:', err)
            })
          } else {
            chrome.alarms.clear(SYNC_KEEPALIVE_ALARM)
          }
        }
      })
      .catch(error => {
        console.warn('[Background] Alarm skipped because network initialization failed:', error)
      })
  })

  chrome.storage.onChanged.addListener((changes, areaName) => {
    const descriptor = areaName === 'session' && changes[CREDENTIAL_SESSION_DESCRIPTOR_KEY]
    if (
      (descriptor &&
        (descriptor.oldValue?.globalUnlockEpoch !== descriptor.newValue?.globalUnlockEpoch ||
          JSON.stringify(descriptor.oldValue?.unlockedCredentials) !==
            JSON.stringify(descriptor.newValue?.unlockedCredentials))) ||
      (areaName === 'local' && (changes[WALLET_STATE_KEY] || changes[SETTINGS_STORAGE_KEY]))
    ) {
      void runtimeNetworkReady.then(() => invalidateVotingDrafts()).catch(() => {})
    }
    if (areaName === 'local' && changes[RPC_REGISTRY_CACHE_KEY]?.newValue !== undefined) {
      void applyRefreshedZcashRpcPool(true).catch(error => {
        console.warn('[Background] RPC registry reload failed:', error)
      })
    }
    if (
      areaName === 'session' &&
      (changes.session_password?.newValue !== undefined ||
        changes.session_key_material?.newValue !== undefined)
    ) {
      handleWalletLock().catch(error => {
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
      backgroundServices.backgroundAutoLock.reconcile().catch(error => {
        console.warn('[Background] Auto-lock scheduling failed:', error)
      })
      if (Object.prototype.hasOwnProperty.call(changes, SETTINGS_STORAGE_KEY)) {
        if (backgroundState.networkRestartRequired) return
        scheduleMultichainRuntimeReload().catch(error => {
          console.warn('[Multichain Runtime] Settings reload failed:', error)
        })
      }
    }
  })

  Promise.all([backgroundServices.trustedStorageAccessReady, runtimeNetworkReady])
    .then(([storageRestricted]) => {
      if (!storageRestricted) return
      return chrome.storage.session
        .get(['session_password', 'session_key_material'])
        .then(legacy => {
          if (legacy.session_password !== undefined || legacy.session_key_material !== undefined) {
            return handleWalletLock()
          }
          return backgroundServices.backgroundAutoLock.reconcile().then(() => mempool.reconcile())
        })
    })
    .catch(error => {
      console.warn('[Background] Initial credential session reconciliation failed:', error)
    })
}
