import { DEFAULT_NETWORK, getNetworkConfig, getZcashRpcPoolKey } from '@/lib/runtime-network'
import type { Network } from '@/types'
import { backgroundState, runtimeNetworkReady } from './runtime-state'
import { backgroundServices } from './services'
import { BALANCE_SYNC_ALARM, BALANCE_SYNC_SCHEDULE_STATE_KEY, mempool } from './context'
import { scheduleMultichainRuntimeReload } from './multichain-runtime'
import { createGasStationFundingCoordinator } from '../gas-station/create-gas-station-funding-coordinator'
import { createCombinedEvmSwap } from '../swap/create-combined-evm-swap'
import { createRheaSwapService } from '../swap/rhea/create-rhea-swap-service'
import { createRheaSwapTransactionMonitor } from '../swap/rhea/create-rhea-swap-transaction-monitor'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { credentialLifecycle, type WalletUpgrade } from '../wallet/credential-lifecycle'
import { accountContextTransition } from '../account/account-context-transition'
import { waitForHydration, useWalletStore } from '@/store/wallet-store'
import { backgroundSwapTokenCatalog } from '../swap/swap-token-catalog'
import { logger } from '@/lib/logger'
import {
  ensureRpcEndpointPreferencesLoaded,
  refreshRpcEndpointRegistry,
  syncActiveRpcEndpointPreferencesFromStorage
} from '@/infrastructure/chains/rpc-endpoints'
import { WALLET_CONFIG } from '@/config/wallet'
import { computePassiveSyncDelayMinutes } from '../sync/passive-sync-policy'
import { syncScheduler } from '../sync/sync-scheduler'
import {
  findChainEndpointOverride,
  getActiveChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId } from '@/core/chains/registry'
import { transactionMonitor } from '../transactions/transaction-monitor'
import { zcashTxMonitor } from '../chains/zcash/zcash-tx-monitor'
import {
  recoverSignedRheaSwaps,
  scheduleRheaSwapTransactionMonitorRetry
} from '../swap/rhea/rhea-swap-transaction-monitor'
import { removeLegacyNymPreferences } from '@/lib/wallet-settings-storage'
import {
  enqueueExtensionDisplayModeUpdate,
  initializeExtensionDisplayMode
} from '../settings/extension-display-mode'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import type { AccountScope } from '@/core/wallet/account-scope'

const LEGACY_EXTENSION_PERMISSIONS = [
  'clipboardRead',
  'windows',
  'tabs',
  'history',
  'webNavigation'
] as const

export async function removeLegacyExtensionPermissions(): Promise<void> {
  const granted = await chrome.permissions.getAll()
  const obsolete = LEGACY_EXTENSION_PERMISSIONS.filter(permission =>
    granted.permissions?.includes(permission)
  )
  if (obsolete.length === 0) return

  const removed = await chrome.permissions.remove({ permissions: obsolete })
  if (removed) {
    console.log('[Background] Removed legacy extension permissions:', obsolete.join(', '))
  } else {
    console.warn('[Background] Unable to remove legacy extension permissions:', obsolete.join(', '))
  }
}

export function rheaSignedRecoveryJobs() {
  return backgroundState.swapActions?.recoveries ?? []
}

export async function ensureBalanceSyncAlarm(probeFailed?: boolean): Promise<void> {
  const stored = await chrome.storage.session.get(BALANCE_SYNC_SCHEDULE_STATE_KEY)
  const previous = Number(stored[BALANCE_SYNC_SCHEDULE_STATE_KEY]?.failureCount ?? 0)
  let failureCount = previous
  if (probeFailed === true) failureCount = Math.min(previous + 1, 8)
  if (probeFailed === false) failureCount = 0
  const periodInMinutes = computePassiveSyncDelayMinutes({
    baseMinutes: WALLET_CONFIG.SYNC.BACKGROUND_POLL_MINUTES,
    maxMinutes: WALLET_CONFIG.SYNC.BACKGROUND_POLL_MAX_BACKOFF_MINUTES,
    failureCount
  })
  if (failureCount !== previous) {
    await chrome.storage.session.set({ [BALANCE_SYNC_SCHEDULE_STATE_KEY]: { failureCount } })
  }
  const existing = await chrome.alarms.get(BALANCE_SYNC_ALARM)
  if (existing?.periodInMinutes !== periodInMinutes) {
    await chrome.alarms.create(BALANCE_SYNC_ALARM, {
      delayInMinutes: periodInMinutes,
      periodInMinutes
    })
  }
}

// ============================================
// Silent WASM Initialization on Extension Start
// ============================================

/**
 * Silently initialize WASM and Worker
 * Called on Background startup to pre-warm the WASM environment
 */
export function applyRefreshedZcashRpcPool(fromStorage = false): Promise<void> {
  return accountContextTransition.runActiveOperation(async () => {
    if (
      backgroundState.networkRestartRequired ||
      backgroundState.appliedZcashRpcPoolKey === undefined
    )
      return
    if (fromStorage) await syncActiveRpcEndpointPreferencesFromStorage()
    const override = findChainEndpointOverride(
      getActiveChainEndpointSettings(),
      getZcashChainId(DEFAULT_NETWORK)
    )
    if (override?.rpc) return
    const poolKey = getZcashRpcPoolKey(getNetworkConfig(DEFAULT_NETWORK))
    if (poolKey === backgroundState.appliedZcashRpcPoolKey) return
    await backgroundZcashWalletRuntime.reloadZcashRpcConnections()
    backgroundState.appliedZcashRpcPoolKey = poolKey
    mempool.reconcile()
    syncScheduler.onRequestSync()
  })
}

export function silentInitializeWasm(): Promise<void> {
  if (!backgroundState.backgroundInitializationPromise) {
    backgroundState.backgroundInitializationPromise = performSilentWasmInitialization()
  }
  return backgroundState.backgroundInitializationPromise
}

export async function performSilentWasmInitialization(): Promise<void> {
  try {
    await backgroundServices.walletMetadataReady
    await waitForHydration()

    restoreStuckWithdrawMonitors().catch(err => {
      console.warn('[Background] Failed to restore stuck withdraw monitors:', err)
    })

    await backgroundZcashWalletRuntime.initialize()
    await backgroundServices.walletCleanupCoordinator.resumePendingCleanup()

    backgroundState.appliedZcashRpcPoolKey = getZcashRpcPoolKey(getNetworkConfig(DEFAULT_NETWORK))
    void refreshRpcEndpointRegistry()
      .then(() => applyRefreshedZcashRpcPool())
      .catch(error => {
        console.warn('[Background] RPC registry refresh failed:', error)
      })

    syncScheduler.resumeInterrupted().catch(err => {
      console.warn('[Background] Failed to resume interrupted sync:', err)
    })
  } catch (error) {
    console.warn('[Background] Silent WASM initialization failed:', error)
    throw error
  }
}

export async function restoreStuckWithdrawMonitors(): Promise<void> {
  const accountScopes = getZcashAccountScopes()
  if (accountScopes.length > 0) {
    await Promise.all([
      DEFAULT_NETWORK === 'mainnet'
        ? transactionMonitor.restorePendingWithdrawals(accountScopes)
        : Promise.resolve(),
      zcashTxMonitor.restoreStuckWithdrawals(accountScopes),
      backgroundServices.backgroundNetworkServicesReady.then(() =>
        backgroundServices.rheaSwapTransactionMonitor?.restorePendingZcashSwaps(accountScopes)
      )
    ])
  }
}

export function getZcashAccountScopes(): AccountScope[] {
  const { wallets, currentNetwork } = useWalletStore.getState()
  return wallets.flatMap(wallet =>
    wallet.accounts
      .filter(account => isAccountNetworkEnabled(account, currentNetwork, 'zcash'))
      .map(account => ({
        accountKey: `${currentNetwork}_${wallet.id}_${account.id}`,
        walletId: wallet.id,
        accountId: account.id
      }))
  )
}

function initializeNetworkBoundServices(network: Network): void {
  backgroundServices.rheaSwapService = createRheaSwapService(network)
  backgroundServices.combinedEvmSwap = createCombinedEvmSwap(network)
  backgroundServices.gasStationFundingCoordinator = createGasStationFundingCoordinator(network)
  backgroundServices.rheaSwapTransactionMonitor = createRheaSwapTransactionMonitor(network)
}

export function startBackgroundRuntime(): void {
  const trustedStorageAccessReady = Promise.all([
    chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
    chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  ])
    .then(() => true)
    .catch(error => {
      console.error('[Security] Failed to restrict extension storage access:', error)
      return false
    })
  backgroundServices.trustedStorageAccessReady = trustedStorageAccessReady

  void Promise.allSettled([
    chrome.alarms.clear('analytics-collector-outbox'),
    removeLegacyNymPreferences(),
    chrome.storage.local.remove([
      'analytics_collector_outbox_v1',
      'pmf_observations_v1',
      'ga_client_id',
      'anonymous_analytics_enabled',
      'rhea_analytics_consent',
      'nym_intro_notice_shown'
    ]),
    chrome.storage.session.remove([
      'ga_session_state',
      'ga_session_id',
      'ga_country_cache',
      'nymTunnelStatus'
    ])
  ])
  removeLegacyExtensionPermissions().catch(error => {
    console.warn('[Background] Failed to remove legacy extension permissions:', error)
  })

  enqueueExtensionDisplayModeUpdate(initializeExtensionDisplayMode).catch(error => {
    console.warn('[Background] Failed to restore extension display mode:', error)
  })

  // Network-bound services start only after the persisted global mode is resolved.
  const [walletUpgrade] = Object.values(
    import.meta.glob<WalletUpgrade>('../wallet/v1-to-v2-migration.ts', {
      eager: true,
      import: 'default'
    })
  )
  credentialLifecycle.upgrade = walletUpgrade
  backgroundServices.walletUpgrade = walletUpgrade
  const walletMetadataReady = runtimeNetworkReady.then(network => {
    initializeNetworkBoundServices(network)
    return walletUpgrade?.prepare()
  })
  backgroundServices.walletMetadataReady = walletMetadataReady
  const multichainStartupReady = walletMetadataReady.then(async () => {
    void backgroundSwapTokenCatalog.prepareCacheStorage().catch(console.error)
    await waitForHydration()
    await accountContextTransition
      .runActiveOperation(() => credentialLifecycle.reconcileWalletDeletions())
      .catch(error => {
        logger.error(
          '[Wallet] Reimported wallet metadata recovery failed',
          undefined,
          undefined,
          error
        )
      })
    await ensureRpcEndpointPreferencesLoaded().catch(() => {})
    await scheduleMultichainRuntimeReload()
  })
  backgroundServices.multichainStartupReady = multichainStartupReady

  const backgroundNetworkServicesReady = multichainStartupReady
    .then(async () => {
      // Solana and NEAR recovery acquire the account operation lock themselves.
      await Promise.all([
        DEFAULT_NETWORK === 'mainnet'
          ? transactionMonitor.init()
          : chrome.alarms.clear('transaction-monitor-alarm').then(() => undefined),
        zcashTxMonitor.init(),
        backgroundState.solanaTransactionMonitor?.init(),
        backgroundState.nearTransactionMonitor?.init(),
        backgroundServices.rheaSwapTransactionMonitor?.init().catch(console.error) ??
          Promise.resolve()
      ])
      if (await recoverSignedRheaSwaps(rheaSignedRecoveryJobs())) {
        await scheduleRheaSwapTransactionMonitorRetry().catch(console.error)
      }
      await backgroundState.nearIntentsTransactionMonitor?.init()
      await backgroundServices.gasStationFundingCoordinator.resume().catch(error => {
        console.warn('[Gas Station Funding] Resume failed:', error)
      })
    })
    .catch(error => {
      console.warn('[Background] Network runtime initialization failed:', error)
      throw error
    })
  backgroundServices.backgroundNetworkServicesReady = backgroundNetworkServicesReady

  syncScheduler.onPassiveSyncOutcome = status => {
    if (status === 'aborted' || status === 'skipped') return
    void ensureBalanceSyncAlarm(status === 'failed').catch(error => {
      console.warn('[Background] Failed to schedule next balance sync after scan:', error)
    })
  }

  ensureBalanceSyncAlarm().catch(error => {
    console.warn('[Background] Failed to schedule balance sync alarm:', error)
  })
}
