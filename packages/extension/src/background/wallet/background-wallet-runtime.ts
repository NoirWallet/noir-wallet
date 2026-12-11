import { request } from '@/lib/runtime-request'
import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { SecureStorage } from '@/core/wallet/secure-storage'
import { logger } from '@/lib/logger'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { WalletCleanupCoordinator } from '@/background/wallet/wallet-cleanup'
import { forwardKeyringRpcToOffscreen, getWorkerClient } from '@/core/worker/client'
import { AutoLockCoordinator, WALLET_AUTO_LOCK_ALARM } from '@/background/wallet/session/auto-lock'
import { credentialLifecycle } from '@/background/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { WalletSessionLifecycle } from '@/background/wallet/session/session-lifecycle'
import {
  createWalletUnlockHandlers,
  loadWalletSessionRestoreTarget,
  type WalletUnlockResult
} from '@/background/wallet/session/wallet-unlock'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import { bitcoinFeatureRuntimePolicy } from '@/background/network/shared/chain-feature-runtime'
import { accountContextTransition } from '@/background/account/account-context-transition'
import { dappHandler } from '@/background/dapp/shared/dapp-handler'
import { pendingRequestsManager } from '@/background/dapp/approvals/pending-requests'
import { createAccountSwitchHandlers } from '@/background/account/account-switch'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import { syncScheduler } from '@/background/network/zcash/sync-scheduler'
import {
  cancelAllLedgerSigning,
  configureLedgerSigningCoordinator,
  registerLedgerSigningTabLifecycle
} from '@/background/hardware/ledger-signing-coordinator'
import {
  cancelAllKeystoneEvmSigning,
  registerKeystoneEvmSigningTabLifecycle
} from '@/background/hardware/keystone-evm-message-signing'
import { WALLET_CONFIG } from '@/config/wallet'
import { SETTINGS_STORAGE_KEY, resolvePersistedAutoLockMs } from '@/lib/wallet-settings-storage'
import { createSessionMessageHandlers } from '@/background/wallet/session/messages'
import { createAccountMessageHandlers } from '@/background/account/messages'
import { createCredentialMessageHandlers } from '@/background/credentials/messages'
import { createKeystoneSigning } from '@/background/hardware/handlers/keystone'
import { createPresence } from '@/background/wallet/handlers/presence'
import {
  createHardwareProvisioningMessageHandlers,
  createLedgerSigningMessageHandlers
} from '@/background/hardware/messages'
import { parseChainId } from '@/core/chains/registry'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'
import type { BackgroundRuntimeDependencies } from '@/background/background-context'

type EnabledPrivateKeyChainFamily = 'eip155' | 'bip122' | 'solana' | 'near'

export function createBackgroundWalletRuntime(deps: BackgroundRuntimeDependencies) {
  const { context, peers } = deps
  let walletStorageRepository!: IndexedDbStorageV2Repository
  let accountSwitch!: ReturnType<typeof createAccountSwitchHandlers>
  let backgroundAutoLock!: AutoLockCoordinator
  let walletCleanupCoordinator!: WalletCleanupCoordinator
  let promptUnlock!: (options?: { readonly restoreZcashRuntime?: boolean }) => Promise<void>
  let performWalletUnlock!: (password: string) => Promise<WalletUnlockResult>

  async function readAutoLockDuration() {
    const settings = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    return resolvePersistedAutoLockMs(
      settings[SETTINGS_STORAGE_KEY],
      WALLET_CONFIG.SECURITY.AUTO_LOCK.DEFAULT_MS,
      WALLET_CONFIG.SECURITY.AUTO_LOCK.OPTIONS.map(option => option.value)
    )
  }

  function registerHardwareSigningLifecycles() {
    registerLedgerSigningTabLifecycle()
    registerKeystoneEvmSigningTabLifecycle()
  }

  function configureLedgerSigning() {
    configureLedgerSigningCoordinator(async scope => {
      if (context.restart.isRequired() || !(await credentialSession.hasUnlockSession()))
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

  function resolveEnabledPrivateKeyChainFamily(value: unknown): EnabledPrivateKeyChainFamily {
    if (
      (value === 'eip155' || value === 'bip122' || value === 'solana' || value === 'near') &&
      isNewWalletFamilyEnabled(value, __ENABLED_CHAIN_FEATURE_FLAGS__)
    )
      return value
    throw new Error('Private-key chain is not enabled in this build')
  }

  function resolveEnabledPrivateKeyExportChainId(value: unknown): string {
    if (typeof value !== 'string') throw new Error('Private-key export chain is invalid')
    if (value.startsWith('solana:')) resolveEnabledPrivateKeyChainFamily('solana')
    if (value.startsWith('near:')) resolveEnabledPrivateKeyChainFamily('near')
    return value
  }

  function createWalletStorageRepository() {
    walletStorageRepository = new IndexedDbStorageV2Repository()
    return walletStorageRepository
  }

  async function readActiveWalletScope() {
    if (context.restart.isRequired()) return null
    const active = (await readActiveStorageV2Snapshot(walletStorageRepository))?.manifest
      .activeAccount
    return active ? { ...active, network: DEFAULT_NETWORK } : null
  }

  function createSessionLifecycle() {
    const walletSessionLifecycle = new WalletSessionLifecycle({
      authenticate: performWalletUnlock,
      resumePendingCleanup: () => walletCleanupCoordinator.resumePendingCleanup(),
      refreshReceiptsWhenReady: async () => {
        await context.multichainStartupReady
        await peers().activity.notifications.refreshReceipts()
      },
      runtime: backgroundZcashWalletRuntime,
      credentials: credentialSession,
      sync: syncScheduler,
      accountContext: accountContextTransition,
      loadRestoreTarget: loadWalletSessionRestoreTarget,
      reconcileWalletBeforeLock: async () => {
        const walletId = useWalletStore.getState().currentWalletId
        if (walletId) await getWorkerClient(walletId).reconcileWallet(true)
      },
      invalidateRecoveryScope: peers().zcash.invalidateRecoveryScope,
      cancelKeystoneSigning: cancelAllKeystoneEvmSigning,
      cancelLedgerSigning: cancelAllLedgerSigning,
      cancelPendingRequests: () => pendingRequestsManager.cancelAll(),
      clearConfidentialSessions: () => peers().swap.confidentialFundingStore.clearAllSessions(),
      recreateKeyringWorkers: walletId =>
        forwardKeyringRpcToOffscreen<boolean>('worker.recreate', { walletId }),
      hasOffscreenDocument: () => chrome.offscreen?.hasDocument?.(),
      notifyWalletLocked: async () => {
        dappHandler.clearPermissions()
        await dappHandler.notifyAccountsChanged([])
        await peers().dapp.notifyEvmAccountsChanged()
        await context.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged()
        await context.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged()
        await context.multichainRuntime.nearDAppHandler?.notifyAccountsChanged()
        await context.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
      },
      scheduleLockRetry: () =>
        chrome.alarms.create(WALLET_AUTO_LOCK_ALARM, { when: Date.now() + 60_000 }),
      readLastActivityTime: () => SecureStorage.getLastActivityTime(),
      readAutoLockMs: readAutoLockDuration
    })
    context.provideWalletSessionLifecycle(walletSessionLifecycle)
    return walletSessionLifecycle
  }

  const notifyAccountsChangedWithoutZcash = () => [
    dappHandler.notifyAccountsChanged([]),
    peers().dapp.notifyEvmAccountsChanged(),
    context.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged(),
    context.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged(),
    context.multichainRuntime.nearDAppHandler?.notifyAccountsChanged(),
    context.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
  ]

  function createUnlockHandlers() {
    const unlock = createWalletUnlockHandlers({
      restoreRuntimeFromSession: () => context.walletSessionLifecycle.restoreRuntimeFromSession(),
      lockRuntimeState: () => context.walletSessionLifecycle.lockRuntimeState(),
      synchronizeCurrentSoftwareWalletNetworkMetadata:
        peers().network.synchronizeCurrentSoftwareWalletNetworkMetadata,
      notifyNativeV2AccountsChanged: notifyAccountsChangedWithoutZcash,
      notifyRestoredZcashAccounts: async () => {
        await dappHandler.initialize()
        await dappHandler.restorePermissionsFromStorage()

        const account = await backgroundZcashWalletRuntime.getCurrentAccount()
        if (account) {
          await dappHandler.notifyAccountsChanged({
            transparent: account.addresses.transparent,
            shielded: account.addresses.shielded
          })
        }
        await peers().dapp.notifyEvmAccountsChanged()
        await context.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged()
        await context.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged()
        await context.multichainRuntime.nearDAppHandler?.notifyAccountsChanged()
        await context.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
      }
    })
    promptUnlock = unlock.promptUnlock
    performWalletUnlock = unlock.performWalletUnlock
    return unlock
  }

  function createAccountSwitch() {
    const {
      finishReimportedAccountSwitch,
      handleAccountSwitchedMessage,
      handleImportPrivateKeyWallet,
      handleSwitchWalletAccount
    } = createAccountSwitchHandlers({
      isLockCleanupPending: () => context.walletSessionLifecycle.isLockCleanupPending,
      captureAccountSwitchCompletion: peers().zcash.captureAccountSwitchCompletion,
      handleAccountSwitched,
      notifyNativeActiveAccount: () => [
        ...notifyAccountsChangedWithoutZcash(),
        context.balanceStore.refreshActive()
      ]
    })
    accountSwitch = {
      finishReimportedAccountSwitch,
      handleAccountSwitchedMessage,
      handleImportPrivateKeyWallet,
      handleSwitchWalletAccount
    }
    return accountSwitch
  }

  function createAutoLock() {
    backgroundAutoLock = new AutoLockCoordinator({
      readLastActivityTime: () => SecureStorage.getLastActivityTime(),
      readAutoLockMs: readAutoLockDuration,
      hasUnlockSession: () => credentialSession.hasUnlockSession(),
      hasUnlockedRuntime: () => context.walletSessionLifecycle.hasUnlockedRuntime(),
      lockOrphanedRuntime: () => context.walletSessionLifecycle.lockIfOrphaned(),
      lock: () => context.walletSessionLifecycle.lockIfExpired(),
      scheduleAlarm: async when => {
        await chrome.alarms.create(WALLET_AUTO_LOCK_ALARM, { when })
      },
      clearAlarm: async () => {
        await chrome.alarms.clear(WALLET_AUTO_LOCK_ALARM)
      }
    })
    return backgroundAutoLock
  }

  function createWalletCleanup() {
    walletCleanupCoordinator = new WalletCleanupCoordinator(
      handleAccountSwitched,
      async () => {
        await context.multichainRuntime.evmTransferRouter?.clearPendingTransfers()
        await context.multichainRuntime.bitcoinTransferController?.clearPendingTransfers()
        await context.multichainRuntime.solanaTransferController?.clearPendingTransfers()
        await context.multichainRuntime.nearTransferController?.clearPendingTransfers()
        await peers().swap.rheaSwapTransactionMonitor?.clear()
      },
      (walletId, accountIds) =>
        peers().swap.rheaSwapTransactionMonitor?.removeAccounts(walletId, accountIds) ??
        Promise.resolve()
    )
    return walletCleanupCoordinator
  }

  function createMessageHandlers(): BackgroundMessageGroups {
    return {
      parsed: [
        publishRuntimeHandlers(
          createSessionMessageHandlers({
            backgroundAutoLock,
            silentInitializeWasm: peers().zcash.silentInitializeWasm,
            walletSessionLifecycle: context.walletSessionLifecycle
          })
        ),
        publishRuntimeHandlers(
          createAccountMessageHandlers({
            balanceStore: context.balanceStore,
            bitcoinFeatureRuntimePolicy: bitcoinFeatureRuntimePolicy,
            chainEndpointSettingsCoordinator: peers().network.chainEndpointSettingsCoordinator,
            handleAccountSwitched,
            handleAccountSwitchedMessage: accountSwitch.handleAccountSwitchedMessage,
            handleAddWalletAccount: peers().zcash.handleAddWalletAccount,
            handleInspectNextZcashAccountHistory:
              peers().zcash.handleInspectNextZcashAccountHistory,
            handleSwitchWalletAccount: accountSwitch.handleSwitchWalletAccount,
            handleWalletCreated,
            multichainRuntime: context.multichainRuntime,
            walletCleanupCoordinator
          })
        ),
        publishRuntimeHandlers(
          createCredentialMessageHandlers({
            assertViewingKeyExportAvailable,
            finishReimportedAccountSwitch: accountSwitch.finishReimportedAccountSwitch,
            handleImportPrivateKeyWallet: accountSwitch.handleImportPrivateKeyWallet,
            handleSwitchWalletAccount: accountSwitch.handleSwitchWalletAccount,
            resolveEnabledPrivateKeyChainFamily,
            resolveEnabledPrivateKeyExportChainId,
            synchronizeCurrentSoftwareWalletNetworkMetadata:
              peers().network.synchronizeCurrentSoftwareWalletNetworkMetadata,
            walletSessionLifecycle: context.walletSessionLifecycle
          })
        ),
        publishRuntimeHandlers(
          createHardwareProvisioningMessageHandlers({
            walletSessionLifecycle: context.walletSessionLifecycle
          })
        ),
        publishRuntimeHandlers(
          createKeystoneSigning({
            isSigningInterrupted: () =>
              context.restart.isRequired() || context.walletSessionLifecycle.isLockCleanupPending
          })
        ),
        publishRuntimeHandlers(
          createPresence({ hasActiveWalletSet: () => credentialLifecycle.hasActiveWalletSet() })
        )
      ],
      handlerValidated: []
    }
  }

  function createLedgerSigningHandlers() {
    return publishRuntimeHandlers(
      createLedgerSigningMessageHandlers({ multichainRuntime: context.multichainRuntime })
    )
  }

  function assertViewingKeyExportAvailable(signal?: AbortSignal): void {
    signal?.throwIfAborted()
    if (context.restart.isRequired() || context.walletSessionLifecycle.isLockCleanupPending) {
      throw new Error('Viewing key export was interrupted. Try again.')
    }
  }

  function handleWalletCreated(
    password: string
  ): Promise<Awaited<ReturnType<typeof credentialLifecycle.synchronizeRetainedV1>>> {
    return context.walletSessionLifecycle.runTransition(() =>
      accountContextTransition.runActiveOperation(async () => {
        syncScheduler.pauseForTx()
        syncScheduler.abortSync()
        try {
          await rehydrateWalletStore()
          await backgroundZcashWalletRuntime.initialize()
          await backgroundZcashWalletRuntime.lock()
          const credentials = await credentialLifecycle.synchronizeRetainedV1(password)
          await credentialSession.unlock(password)
          const unlocked = await backgroundZcashWalletRuntime.unlock(password, {
            skipFailCount: true
          })
          if (!unlocked.success) throw new Error('Wallet provisioning password is invalid')
          const currentWalletId = useWalletStore.getState().currentWalletId
          const currentWallet = currentWalletId
            ? useWalletStore.getState().getWallet(currentWalletId)
            : null
          if (
            currentWalletId &&
            !isZcashHardwareKeySource(currentWallet?.keySource) &&
            !(await credentialSession.bindZcashCredential(currentWalletId))
          ) {
            await context.walletSessionLifecycle.lockRuntimeState()
            throw new Error('Unable to bind the Zcash credential session')
          }
          await peers().network.synchronizeCurrentSoftwareWalletNetworkMetadata()
          logger.log(
            'Zcash wallet runtime re-initialized after wallet creation',
            useWalletStore.getState().currentWalletId || undefined
          )
          syncScheduler.onRequestSync()
          return credentials
        } catch (error) {
          await context.walletSessionLifecycle.lockRuntimeState().catch(() => {})
          throw error
        } finally {
          syncScheduler.resumeAfterTx()
        }
      })
    )
  }

  async function handleAccountSwitched({
    refreshPortfolio = true
  }: { refreshPortfolio?: boolean } = {}): Promise<void> {
    cancelAllKeystoneEvmSigning('Account changed. Review this action again.')
    await cancelAllLedgerSigning('Account changed. Review this action again.')
    try {
      const account = backgroundZcashWalletRuntime.getCurrentAccount()

      await Promise.allSettled([
        dappHandler.notifyAccountsChanged(
          account && isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')
            ? { transparent: account.addresses.transparent, shielded: account.addresses.shielded }
            : []
        ),
        peers().dapp.notifyEvmAccountsChanged(),
        context.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged(),
        context.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged(),
        context.multichainRuntime.nearDAppHandler?.notifyAccountsChanged(),
        context.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
      ])
      if (refreshPortfolio) {
        context.balanceStore.refreshActive(undefined, { automatic: true }).catch(error => {
          console.warn('[Portfolio] Account refresh failed:', error)
        })
      }
    } catch (error) {
      console.warn('[Background] Account switch notification error:', error)
      await dappHandler.notifyAccountsChanged([]).catch(() => {})
      await peers()
        .dapp.notifyEvmAccountsChanged()
        .catch(() => {})
      await context.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged().catch(() => {})
      await context.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged().catch(() => {})
      await context.multichainRuntime.nearDAppHandler?.notifyAccountsChanged().catch(() => {})
      await context.multichainRuntime.multichainSessionDAppHandler
        ?.notifyAllSessionsChanged()
        .catch(() => {})
    }
    await request({ type: 'account/context-changed' }).catch(() => {})
    void context.multichainStartupReady
      .then(() => peers().activity.notifications.refreshReceipts())
      .catch(() => {})
  }

  async function assertCurrentZcashNetworkEnabled(): Promise<void> {
    await rehydrateWalletStore()
    const { currentWalletId, currentAccountId, currentNetwork } = useWalletStore.getState()
    const account =
      currentWalletId && currentAccountId
        ? useWalletStore.getState().getAccount(currentWalletId, currentAccountId)
        : null
    if (!account || !isAccountNetworkEnabled(account, currentNetwork, 'zcash')) {
      throw new Error('Zcash is not enabled for this account')
    }
    await credentialLifecycle.assertActiveAccountSupportsChain(
      currentWalletId!,
      currentAccountId!,
      'zcash'
    )
  }

  function initialize() {
    createWalletStorageRepository()
    createUnlockHandlers()
    createSessionLifecycle()
    createAccountSwitch()
    createAutoLock()
    configureLedgerSigning()
    registerHardwareSigningLifecycles()
  }

  // Cleanup closes over session state created above and is read by WASM startup after listeners exist.
  function completeInitialization() {
    createWalletCleanup()
  }

  function handleAlarm(name: string): boolean {
    if (name !== WALLET_AUTO_LOCK_ALARM) return false
    backgroundAutoLock.reconcile().catch(error => {
      console.warn('[Background] Auto-lock reconciliation failed:', error)
    })
    return false
  }

  function handleStorageChange(
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: chrome.storage.AreaName
  ) {
    if (
      areaName === 'session' &&
      (changes.session_password?.newValue !== undefined ||
        changes.session_key_material?.newValue !== undefined)
    ) {
      context.walletSessionLifecycle.lock().catch(error => {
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
      backgroundAutoLock.reconcile().catch(error => {
        console.warn('[Background] Auto-lock scheduling failed:', error)
      })
      if (Object.prototype.hasOwnProperty.call(changes, SETTINGS_STORAGE_KEY)) {
        if (context.restart.isRequired()) return
        context.multichainRuntime.scheduleReload().catch(error => {
          console.warn('[Multichain Runtime] Settings reload failed:', error)
        })
      }
    }
  }

  return {
    get storageRepository() {
      return walletStorageRepository
    },
    get autoLock() {
      return backgroundAutoLock
    },
    get cleanupCoordinator() {
      return walletCleanupCoordinator
    },
    readActiveWalletScope,
    promptUnlock: (options?: { readonly restoreZcashRuntime?: boolean }) => promptUnlock(options),
    assertCurrentZcashNetworkEnabled,
    assertViewingKeyExportAvailable,
    handleAccountSwitched,
    handleWalletCreated,
    resolveEnabledPrivateKeyChainFamily,
    resolveEnabledPrivateKeyExportChainId,
    initialize,
    completeInitialization,
    handleAlarm,
    handleStorageChange,
    createMessageHandlers,
    createLedgerSigningHandlers
  }
}
