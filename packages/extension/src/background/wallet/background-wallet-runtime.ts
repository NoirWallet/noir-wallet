import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { dappHandler } from '@/background/dapp/dapp-handler'
import { backgroundZcashWalletRuntime } from '@/background/wallet/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { pendingRequestsManager } from '@/background/approvals/pending-requests'
import { SecureStorage } from '@/core/wallet/secure-storage'
import { logger } from '@/lib/logger'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { syncScheduler } from '@/background/wallet/sync-scheduler'
import { WalletCleanupCoordinator } from '@/background/wallet/wallet-cleanup'
import { forwardKeyringRpcToOffscreen, getWorkerClient } from '@/core/worker/client'
import { AutoLockCoordinator, WALLET_AUTO_LOCK_ALARM } from '@/background/wallet/auto-lock'
import { credentialLifecycle } from '@/background/wallet/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/credentials/credential-session'
import { WalletSessionLifecycle } from '@/background/wallet/session-lifecycle'
import { createAccountSwitchHandlers } from '@/background/wallet/account-switch'
import {
  createWalletUnlockHandlers,
  loadWalletSessionRestoreTarget,
  type WalletUnlockResult
} from '@/background/wallet/wallet-unlock'
import { createZcashAccountOperations } from '@/background/wallet/zcash-account-operations'
import {
  isNewWalletFamilyEnabled,
  resolveNearFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import { accountContextTransition } from '@/background/wallet/account-context-transition'
import { cancelAllLedgerSigning } from '@/background/hardware/ledger-signing-coordinator'
import { cancelAllKeystoneEvmSigning } from '@/background/hardware/keystone-evm-message-signing'

type EnabledPrivateKeyChainFamily = 'eip155' | 'bip122' | 'solana' | 'near'

interface Dependencies {
  readonly activityNotifications: import('@/background/activity/activity-notifications').ActivityNotifications
  readonly balanceStore: import('@/store/balance/background').BalanceStore
  readonly captureAccountSwitchCompletion: (walletId: string, accountId: string) => () => void
  readonly confidentialFundingStore: import('@/services/shield/providers/near-confidential/background/store').ChromeConfidentialFundingStore
  readonly invalidateRecoveryScope: () => void
  readonly multichainRuntime: import('@/background/network/multichain-runtime').BackgroundMultichainRuntime
  readonly multichainStartupReady: Promise<void>
  networkRestartRequired: boolean
  readonly notifyEvmAccountsChanged: () => Promise<void>
  readonly readAutoLockDuration: () => Promise<number>
  readonly rheaSwapTransactionMonitor:
    | import('@/services/swap/providers/rhea/background/transaction-monitor').RheaSwapTransactionMonitor
    | null
  readonly synchronizeCurrentSoftwareWalletNetworkMetadata: () => Promise<void>
  readonly walletSessionLifecycle: import('@/background/wallet/session-lifecycle').WalletSessionLifecycle
  readonly walletStorageRepository: import('@/infrastructure/persistence/repositories/indexed-db-storage-v2-repository').IndexedDbStorageV2Repository
}

export function createBackgroundWalletRuntime(deps: Dependencies) {
  function areSolanaOperationsEnabled(): boolean {
    return resolveSolanaFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
  }

  function areNearOperationsEnabled(): boolean {
    return resolveNearFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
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
    const walletStorageRepository = new IndexedDbStorageV2Repository()
    return walletStorageRepository
  }

  async function readActiveWalletScope() {
    if (deps.networkRestartRequired) return null
    const active = (await readActiveStorageV2Snapshot(deps.walletStorageRepository))?.manifest
      .activeAccount
    return active ? { ...active, network: DEFAULT_NETWORK } : null
  }

  function createAccountOperations() {
    const {
      captureAccountSwitchCompletion,
      handleAddWalletAccount,
      handleInspectNextZcashAccountHistory,
      handleResyncZcashWallet,
      invalidateRecoveryScope,
      prepareWalletCoreForTx,
      withSelectedZcashAccountOperation,
      withZcashAccountOperation
    } = createZcashAccountOperations({
      restoreRuntimeFromSession: (): Promise<boolean> =>
        deps.walletSessionLifecycle.restoreRuntimeFromSession(),
      synchronizeCurrentSoftwareWalletNetworkMetadata:
        deps.synchronizeCurrentSoftwareWalletNetworkMetadata,
      isRecoveryUnavailable: (): boolean =>
        deps.networkRestartRequired || deps.walletSessionLifecycle.isLockCleanupPending
    })
    return {
      captureAccountSwitchCompletion,
      handleAddWalletAccount,
      handleInspectNextZcashAccountHistory,
      handleResyncZcashWallet,
      invalidateRecoveryScope,
      prepareWalletCoreForTx,
      withSelectedZcashAccountOperation,
      withZcashAccountOperation
    }
  }

  function createSessionLifecycle(
    authenticate: (password: string) => Promise<WalletUnlockResult>,
    resumePendingCleanup: () => Promise<void>
  ) {
    const walletSessionLifecycle = new WalletSessionLifecycle({
      authenticate,
      resumePendingCleanup,
      refreshReceiptsWhenReady: async () => {
        await deps.multichainStartupReady
        await deps.activityNotifications.refreshReceipts()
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
      invalidateRecoveryScope: deps.invalidateRecoveryScope,
      cancelKeystoneSigning: cancelAllKeystoneEvmSigning,
      cancelLedgerSigning: cancelAllLedgerSigning,
      cancelPendingRequests: () => pendingRequestsManager.cancelAll(),
      clearConfidentialSessions: () => deps.confidentialFundingStore.clearAllSessions(),
      recreateKeyringWorkers: walletId =>
        forwardKeyringRpcToOffscreen<boolean>('worker.recreate', { walletId }),
      hasOffscreenDocument: () => chrome.offscreen?.hasDocument?.(),
      notifyWalletLocked: async () => {
        dappHandler.clearPermissions()
        await dappHandler.notifyAccountsChanged([])
        await deps.notifyEvmAccountsChanged()
        await deps.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged()
        await deps.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged()
        await deps.multichainRuntime.nearDAppHandler?.notifyAccountsChanged()
        await deps.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
      },
      scheduleLockRetry: () =>
        chrome.alarms.create(WALLET_AUTO_LOCK_ALARM, { when: Date.now() + 60_000 }),
      readLastActivityTime: () => SecureStorage.getLastActivityTime(),
      readAutoLockMs: deps.readAutoLockDuration
    })
    return walletSessionLifecycle
  }

  const notifyAccountsChangedWithoutZcash = () => [
    dappHandler.notifyAccountsChanged([]),
    deps.notifyEvmAccountsChanged(),
    deps.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged(),
    deps.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged(),
    deps.multichainRuntime.nearDAppHandler?.notifyAccountsChanged(),
    deps.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
  ]

  function createUnlockHandlers() {
    const { promptUnlock, performWalletUnlock } = createWalletUnlockHandlers({
      restoreRuntimeFromSession: () => deps.walletSessionLifecycle.restoreRuntimeFromSession(),
      lockRuntimeState: () => deps.walletSessionLifecycle.lockRuntimeState(),
      synchronizeCurrentSoftwareWalletNetworkMetadata:
        deps.synchronizeCurrentSoftwareWalletNetworkMetadata,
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
        await deps.notifyEvmAccountsChanged()
        await deps.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged()
        await deps.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged()
        await deps.multichainRuntime.nearDAppHandler?.notifyAccountsChanged()
        await deps.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
      }
    })
    return { promptUnlock, performWalletUnlock }
  }

  function createAccountSwitch() {
    const {
      finishReimportedAccountSwitch,
      handleAccountSwitchedMessage,
      handleImportPrivateKeyWallet,
      handleSwitchWalletAccount
    } = createAccountSwitchHandlers({
      isLockCleanupPending: () => deps.walletSessionLifecycle.isLockCleanupPending,
      captureAccountSwitchCompletion: deps.captureAccountSwitchCompletion,
      handleAccountSwitched,
      notifyNativeActiveAccount: () => [
        ...notifyAccountsChangedWithoutZcash(),
        deps.balanceStore.refreshActive()
      ]
    })
    return {
      finishReimportedAccountSwitch,
      handleAccountSwitchedMessage,
      handleImportPrivateKeyWallet,
      handleSwitchWalletAccount
    }
  }

  function createAutoLock() {
    const backgroundAutoLock = new AutoLockCoordinator({
      readLastActivityTime: () => SecureStorage.getLastActivityTime(),
      readAutoLockMs: deps.readAutoLockDuration,
      hasUnlockSession: () => credentialSession.hasUnlockSession(),
      hasUnlockedRuntime: () => deps.walletSessionLifecycle.hasUnlockedRuntime(),
      lockOrphanedRuntime: () => deps.walletSessionLifecycle.lockIfOrphaned(),
      lock: () => deps.walletSessionLifecycle.lockIfExpired(),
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
    const walletCleanupCoordinator = new WalletCleanupCoordinator(
      handleAccountSwitched,
      async () => {
        await deps.multichainRuntime.evmTransferRouter?.clearPendingTransfers()
        await deps.multichainRuntime.bitcoinTransferController?.clearPendingTransfers()
        await deps.multichainRuntime.solanaTransferController?.clearPendingTransfers()
        await deps.multichainRuntime.nearTransferController?.clearPendingTransfers()
        await deps.rheaSwapTransactionMonitor?.clear()
      },
      (walletId, accountIds) =>
        deps.rheaSwapTransactionMonitor?.removeAccounts(walletId, accountIds) ?? Promise.resolve()
    )
    return walletCleanupCoordinator
  }

  function assertViewingKeyExportAvailable(signal?: AbortSignal): void {
    signal?.throwIfAborted()
    if (deps.networkRestartRequired || deps.walletSessionLifecycle.isLockCleanupPending) {
      throw new Error('Viewing key export was interrupted. Try again.')
    }
  }

  function handleWalletCreated(
    password: string
  ): Promise<Awaited<ReturnType<typeof credentialLifecycle.synchronizeRetainedV1>>> {
    return deps.walletSessionLifecycle.runTransition(() =>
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
            await deps.walletSessionLifecycle.lockRuntimeState()
            throw new Error('Unable to bind the Zcash credential session')
          }
          await deps.synchronizeCurrentSoftwareWalletNetworkMetadata()
          logger.log(
            'Zcash wallet runtime re-initialized after wallet creation',
            useWalletStore.getState().currentWalletId || undefined
          )
          syncScheduler.onRequestSync()
          return credentials
        } catch (error) {
          await deps.walletSessionLifecycle.lockRuntimeState().catch(() => {})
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
        deps.notifyEvmAccountsChanged(),
        deps.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged(),
        deps.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged(),
        deps.multichainRuntime.nearDAppHandler?.notifyAccountsChanged(),
        deps.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
      ])
      if (refreshPortfolio) {
        deps.balanceStore.refreshActive(undefined, { automatic: true }).catch(error => {
          console.warn('[Portfolio] Account refresh failed:', error)
        })
      }
    } catch (error) {
      console.warn('[Background] Account switch notification error:', error)
      await dappHandler.notifyAccountsChanged([]).catch(() => {})
      await deps.notifyEvmAccountsChanged().catch(() => {})
      await deps.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged().catch(() => {})
      await deps.multichainRuntime.solanaDAppHandler?.notifyAccountsChanged().catch(() => {})
      await deps.multichainRuntime.nearDAppHandler?.notifyAccountsChanged().catch(() => {})
      await deps.multichainRuntime.multichainSessionDAppHandler
        ?.notifyAllSessionsChanged()
        .catch(() => {})
    }
    await chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
    void deps.multichainStartupReady
      .then(() => deps.activityNotifications.refreshReceipts())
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

  return {
    readActiveWalletScope,
    areSolanaOperationsEnabled,
    areNearOperationsEnabled,
    assertCurrentZcashNetworkEnabled,
    assertViewingKeyExportAvailable,
    handleAccountSwitched,
    handleWalletCreated,
    resolveEnabledPrivateKeyChainFamily,
    resolveEnabledPrivateKeyExportChainId,
    createWalletStorageRepository,
    createAccountOperations,
    createSessionLifecycle,
    createUnlockHandlers,
    createAccountSwitch,
    createAutoLock,
    createWalletCleanup
  }
}
