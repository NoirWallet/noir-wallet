import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { backgroundZcashWalletRuntime } from '@/background/wallet/zcash-wallet-runtime'
import { DEFAULT_NETWORK, getNetworkConfig, getZcashRpcPoolKey } from '@/lib/runtime-network'
import { createCrossChainMonitorRuntime } from '@/background/transactions/cross-chain-monitor-runtime'
import { logger } from '@/lib/logger'
import { useWalletStore, prepareWalletStoreForUse } from '@/store/wallet-store'
import { syncScheduler } from '@/background/wallet/sync-scheduler'
import { type AccountScope } from '@/core/wallet/account-scope'
import {
  findChainEndpointOverride,
  getActiveChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import { credentialLifecycle } from '@/background/wallet/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/credentials/credential-session'
import { prewarmBackgroundRheaSwapCatalog } from '@/services/swap/background/rhea'
import { getZcashChainId, parseChainId } from '@/core/chains/registry'
import { accountContextTransition } from '@/background/wallet/account-context-transition'
import { configureLedgerSigningCoordinator } from '@/background/hardware/ledger-signing-coordinator'
import { backgroundSwapTokenCatalog } from '@/services/swap/background/token-catalog'
import {
  enqueueExtensionDisplayModeUpdate,
  initializeExtensionDisplayMode
} from '@/background/platform/extension-display-mode'
import {
  refreshRpcEndpointRegistry,
  syncActiveRpcEndpointPreferencesFromStorage
} from '@/infrastructure/chains/rpc-endpoints'

interface Dependencies {
  readonly backgroundAutoLock: import('@/background/wallet/auto-lock').AutoLockCoordinator
  readonly backgroundNetworkServicesReady: Promise<void>
  readonly crossChainMonitors: {
    init: () => Promise<void>
    restoreStuckWithdrawMonitors: (
      accountScopes: import('@/core/wallet/account-scope').AccountScope[],
      ready: Promise<void>
    ) => Promise<void>
    handleAlarm: (name: string) => boolean
    recheckPending: (requestedKey: unknown) => Promise<{ success: boolean; rheaPending: boolean }>
  }
  readonly getStartupSwapChainIds: () => readonly number[]
  readonly LEGACY_EXTENSION_PERMISSIONS: readonly [
    'clipboardRead',
    'windows',
    'tabs',
    'history',
    'webNavigation'
  ]
  readonly multichainRuntime: import('@/background/network/multichain-runtime').BackgroundMultichainRuntime
  readonly multichainStartupReady: Promise<void>
  networkRestartRequired: boolean
  readonly refreshIntentsProtocolAssets: (force?: boolean) => Promise<void>
  readonly rheaSwapEvmSignatureCoordinator:
    | import('@/services/swap/providers/rhea/background/evm-signature').RheaSwapEvmSignatureCoordinator
    | null
  readonly rheaSwapService:
    | import('@/services/swap/providers/rhea/background/service').RheaSwapService
    | null
  readonly rheaSwapTransactionMonitor:
    | import('@/services/swap/providers/rhea/background/transaction-monitor').RheaSwapTransactionMonitor
    | null
  readonly runtimeNetworkReady: Promise<import('@/types/wallet').Network>
  readonly trustedStorageAccessReady: Promise<boolean>
  readonly walletCleanupCoordinator: import('@/background/wallet/wallet-cleanup').WalletCleanupCoordinator
  readonly walletSessionLifecycle: import('@/background/wallet/session-lifecycle').WalletSessionLifecycle
}

export function createBackgroundStartupRuntime(deps: Dependencies) {
  let backgroundInitializationPromise: Promise<void> | null
  let appliedZcashRpcPoolKey: string | undefined

  function configureLedgerSigning() {
    configureLedgerSigningCoordinator(async scope => {
      if (deps.networkRestartRequired || !(await credentialSession.hasUnlockSession()))
        throw new Error('Wallet is locked or restarting')
      const namespace = parseChainId(scope.chainId).namespace
      const family =
        namespace === 'eip155'
          ? 'evm'
          : namespace === 'solana'
            ? 'solana'
            : namespace === 'near'
              ? 'near'
              : namespace === 'bip122'
                ? 'bitcoin'
                : null
      if (!family) throw new Error('Unsupported Ledger chain')
      await credentialLifecycle.assertActiveAccountSupportsChain(
        scope.keyDomainId,
        scope.accountId,
        family
      )
    })
  }

  function restrictStorageAccess() {
    const trustedStorageAccessReady = Promise.all([
      chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
      chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    ])
      .then(() => true)
      .catch(error => {
        console.error('[Security] Failed to restrict extension storage access:', error)
        return false
      })
    return trustedStorageAccessReady
  }

  async function removeLegacyExtensionPermissions(): Promise<void> {
    const granted = await chrome.permissions.getAll()
    const obsolete = deps.LEGACY_EXTENSION_PERMISSIONS.filter(permission =>
      granted.permissions?.includes(permission)
    )
    if (obsolete.length === 0) return

    const removed = await chrome.permissions.remove({ permissions: obsolete })
    if (removed) {
      console.log('[Background] Removed legacy extension permissions:', obsolete.join(', '))
    } else {
      console.warn(
        '[Background] Unable to remove legacy extension permissions:',
        obsolete.join(', ')
      )
    }
  }

  function removeObsoletePermissions() {
    removeLegacyExtensionPermissions().catch(error => {
      console.warn('[Background] Failed to remove legacy extension permissions:', error)
    })
  }

  function restoreDisplayMode() {
    enqueueExtensionDisplayModeUpdate(initializeExtensionDisplayMode).catch(error => {
      console.warn('[Background] Failed to restore extension display mode:', error)
    })
  }

  function startMultichain() {
    const multichainStartupReady = deps.runtimeNetworkReady.then(async () => {
      void backgroundSwapTokenCatalog.prepareCacheStorage().catch(() => {})
      await prepareWalletStoreForUse()
      await accountContextTransition
        .runActiveOperation(() => credentialLifecycle.reconcileNativeWalletDeletions())
        .catch(error => {
          logger.error(
            '[Wallet] Reimported wallet metadata recovery failed',
            undefined,
            undefined,
            error
          )
        })
      await deps.multichainRuntime.scheduleReload()
      if (DEFAULT_NETWORK === 'mainnet' && deps.rheaSwapService) {
        void prewarmBackgroundRheaSwapCatalog(deps.getStartupSwapChainIds()).catch(error => {
          console.warn(
            '[RHEA Swap] Token catalog prewarm failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
        })
      }
      if (DEFAULT_NETWORK === 'mainnet') {
        void backgroundSwapTokenCatalog.refresh().catch(error => {
          console.warn(
            '[Intents assets] Startup token catalog prewarm failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
        })
      }
    })
    return multichainStartupReady
  }

  function createCrossChainMonitors() {
    const crossChainMonitors = createCrossChainMonitorRuntime({
      rhea: deps.rheaSwapTransactionMonitor,
      nearIntents: () => deps.multichainRuntime.nearIntentsTransactionMonitor,
      initSolana: () => deps.multichainRuntime.solanaTransactionMonitor?.init(),
      initNear: () => deps.multichainRuntime.nearTransactionMonitor?.init(),
      refreshProtocolAssets: deps.refreshIntentsProtocolAssets,
      signedRecoveries: [
        {
          name: 'EVM',
          recover: () => deps.rheaSwapEvmSignatureCoordinator?.recoverSigned() ?? Promise.resolve(0)
        },
        {
          name: 'Solana',
          recover: () =>
            deps.multichainRuntime.rheaSwapSolanaCoordinator?.recoverSigned() ?? Promise.resolve(0)
        },
        {
          name: 'NEAR',
          recover: () =>
            deps.multichainRuntime.rheaSwapNearCoordinator?.recoverSigned() ?? Promise.resolve(0)
        }
      ]
    })
    return crossChainMonitors
  }

  function startNetworkServices() {
    const backgroundNetworkServicesReady = deps.multichainStartupReady
      .then(() => deps.crossChainMonitors.init())
      .catch(error => {
        console.warn('[Background] Network runtime initialization failed:', error)
        throw error
      })
    return backgroundNetworkServicesReady
  }

  function initializeWasmStartupState() {
    backgroundInitializationPromise = null
  }

  function applyRefreshedZcashRpcPool(fromStorage = false): Promise<void> {
    return accountContextTransition.runActiveOperation(async () => {
      if (deps.networkRestartRequired || appliedZcashRpcPoolKey === undefined) return
      if (fromStorage) await syncActiveRpcEndpointPreferencesFromStorage()
      const override = findChainEndpointOverride(
        getActiveChainEndpointSettings(),
        getZcashChainId(DEFAULT_NETWORK)
      )
      if (override?.rpc) return
      const poolKey = getZcashRpcPoolKey(getNetworkConfig(DEFAULT_NETWORK))
      if (poolKey === appliedZcashRpcPoolKey) return
      await backgroundZcashWalletRuntime.reloadZcashRpcConnections()
      appliedZcashRpcPoolKey = poolKey
      syncScheduler.onRequestSync()
    })
  }

  function silentInitializeWasm(): Promise<void> {
    if (!backgroundInitializationPromise) {
      backgroundInitializationPromise = performSilentWasmInitialization()
    }
    return backgroundInitializationPromise
  }

  async function performSilentWasmInitialization(): Promise<void> {
    try {
      await deps.runtimeNetworkReady
      await prepareWalletStoreForUse()

      deps.crossChainMonitors
        .restoreStuckWithdrawMonitors(getZcashAccountScopes(), deps.backgroundNetworkServicesReady)
        .catch(err => {
          console.warn('[Background] Failed to restore stuck withdraw monitors:', err)
        })

      await backgroundZcashWalletRuntime.initialize()
      await deps.walletCleanupCoordinator.resumePendingCleanup()

      appliedZcashRpcPoolKey = getZcashRpcPoolKey(getNetworkConfig(DEFAULT_NETWORK))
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

  function getZcashAccountScopes(): AccountScope[] {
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

  function reconcileCredentialSession() {
    Promise.all([deps.trustedStorageAccessReady, deps.runtimeNetworkReady])
      .then(([storageRestricted]) => {
        if (!storageRestricted) return
        return chrome.storage.session
          .get(['session_password', 'session_key_material'])
          .then(legacy => {
            if (
              legacy.session_password !== undefined ||
              legacy.session_key_material !== undefined
            ) {
              return deps.walletSessionLifecycle.lock()
            }
            return deps.backgroundAutoLock.reconcile().then(() => undefined)
          })
      })
      .catch(error => {
        console.warn('[Background] Initial credential session reconciliation failed:', error)
      })
  }

  return {
    getZcashAccountScopes,
    silentInitializeWasm,
    applyRefreshedZcashRpcPool,
    configureLedgerSigning,
    restrictStorageAccess,
    removeObsoletePermissions,
    restoreDisplayMode,
    startMultichain,
    createCrossChainMonitors,
    startNetworkServices,
    initializeWasmStartupState,
    reconcileCredentialSession
  }
}
