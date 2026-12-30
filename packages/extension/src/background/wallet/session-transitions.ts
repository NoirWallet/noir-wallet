import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { backgroundState } from '../bootstrap/runtime-state'
import {
  accountNotifications,
  zcashSession as backgroundZcashWalletRuntime
} from '../bootstrap/chain-runtime'
import { backgroundServices } from '../bootstrap/services'
import { synchronizeCurrentSoftwareWalletNetworkMetadata } from './software-network-metadata'
import { confidentialFundingStore, mempool, walletStorageRepository } from '../bootstrap/context'
import { IndexedDbCredentialRepository } from '@/infrastructure/persistence/repositories'
import { repairLedgerNamedNearImplicitAddresses } from '@/infrastructure/keyring/ledger-hardware-provisioning-coordinator'
import { cancelDeviceInteractions } from '../bootstrap/device-interactions'
import { notifyEvmAccountsChanged } from '../dapp/dapp-network'
import { dappHandler } from '../dapp/dapp-handler'
import { credentialLifecycle } from './credential-lifecycle'
import { credentialSession } from './credential-session'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { resolveWalletUnlockPath } from '@/core/wallet/wallet-unlock-path'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import { CredentialAuthenticationError } from '@/infrastructure/keyring/credential-envelope-authentication'
import { rehydrateWalletStore, useWalletStore, waitForHydration } from '@/store/wallet-store'
import { syncScheduler, withSyncPriority } from '../sync/sync-scheduler'
import { accountContextTransition } from '../account/account-context-transition'
import { pendingRequestsManager } from '../surface/pending-requests'
import { cancelNearAccessKeyWork } from '../chains/near/near-access-key-messages'
import { clearNoirAccountToken } from './noir-account-token'
import { getWorkerClient, forwardKeyringRpcToOffscreen } from '@/infrastructure/worker/client'
import { WALLET_AUTO_LOCK_ALARM } from './auto-lock'

export type UnlockMark = (stage: string) => void

export function enqueueWalletSessionTransition<T>(operation: () => Promise<T>): Promise<T> {
  const result = backgroundState.walletSessionTransition.catch(() => {}).then(operation)
  backgroundState.walletSessionTransition = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

export function handleWalletUnlock(password: string, mark?: UnlockMark): Promise<any> {
  return enqueueWalletSessionTransition(async () => {
    mark?.('queue')
    const result = await withSyncPriority(async () => {
      syncScheduler.abortSync()
      if (!(await syncScheduler.waitForActiveSyncIdle(30_000))) {
        throw new Error('Wallet sync is still stopping. Please try unlocking again.')
      }
      mark?.('sync-idle')
      return accountContextTransition.runActiveOperation(() => performWalletUnlock(password, mark))
    })
    if (result?.success) {
      mark?.('finalize')
      await backgroundServices.walletCleanupCoordinator.resumePendingCleanup()
      mark?.('cleanup')
    }
    return result
  })
}

export function restoreZcashDAppPermissionsAfterUnlock(): void {
  void backgroundZcashWalletRuntime
    .waitForAccountReady(15000)
    .then(() =>
      accountContextTransition.runActiveOperation(async () => {
        if (
          backgroundZcashWalletRuntime.isLocked() ||
          !(await credentialSession.hasUnlockSession())
        )
          return

        await dappHandler.initialize()
        await dappHandler.restorePermissionsFromStorage()

        const account = await backgroundZcashWalletRuntime.getCurrentAccount()
        if (account) {
          await dappHandler.notifyAccountsChanged({
            transparent: account.addresses.transparent,
            shielded: account.addresses.shielded
          })
        }
        await notifyEvmAccountsChanged()
        for (const accounts of accountNotifications) await accounts.notify()
        await backgroundState.multichainSessionDAppHandler?.notifyAllSessionsChanged()
      })
    )
    .catch(err => {
      console.warn('[Background] dApp permission restore deferred:', err)
    })
}

export async function performWalletUnlock(password: string, mark?: UnlockMark): Promise<any> {
  try {
    mark?.('account-queue')
    await backgroundServices.walletMetadataReady
    await waitForHydration()
    await rehydrateWalletStore()
    mark?.('wallet-store')
    await backgroundZcashWalletRuntime.lock()
    mark?.('runtime-lock')

    const attempt = await SecureStorage.getLoginAttempts()
    mark?.('login-check')
    if (attempt.isLocked)
      return {
        success: false,
        isLocked: true,
        remainingAttempts: 0,
        lockRemainingMs: attempt.lockRemainingMs
      }
    if (backgroundServices.walletUpgrade) {
      return await backgroundServices.walletUpgrade.unlock(password, () => unlockV2(password, mark))
    }
    return await unlockV2(password, mark)
  } catch (error) {
    mark?.('failed')
    await performWalletLockState().catch(() => {})
    if (!(error instanceof CredentialAuthenticationError)) throw error
    const failed = await SecureStorage.recordFailedAttempt()
    return {
      success: false,
      failure: 'wrong_password',
      isLocked: failed.isLocked,
      remainingAttempts: failed.remainingAttempts,
      lockRemainingMs: failed.lockRemainingMs
    }
  }
}

async function repairImportedLedgerNamedNearImplicitAddresses(password: string) {
  await repairLedgerNamedNearImplicitAddresses({
    storageRepository: walletStorageRepository,
    credentialRepository: new IndexedDbCredentialRepository(),
    password
  }).catch(() => {})
}

export async function unlockV2(password: string, mark?: UnlockMark) {
  mark?.('upgrade-check')
  const credentialStatus = await credentialLifecycle.prepareUnlock(password)
  mark?.('prepare-credentials')
  const walletState = useWalletStore.getState()
  const unlockPath = resolveWalletUnlockPath(
    await credentialLifecycle.getActiveWalletSetMode(),
    await credentialLifecycle.activeAccountSupportsChain('zcash'),
    walletState.wallets.some(
      wallet => wallet.id === walletState.currentWalletId || wallet.accounts.length > 0
    )
  )
  mark?.('resolve-path')
  if (unlockPath.kind === 'native-v2') {
    if (unlockPath.restoreZcashRuntime) {
      const restored = await backgroundZcashWalletRuntime.unlock(password, {
        allowMissingCredentialRecovery: true
      })
      mark?.('zcash-unlock')
      if (!restored.success) return restored
    }
    const descriptor = await credentialSession.unlock(password, Date.now(), mark)
    if (!descriptor) throw new Error('No active Wallet credential was found')
    await Promise.all([SecureStorage.resetLoginAttempts(), SecureStorage.saveLastActivityTime()])
    await Promise.allSettled([
      dappHandler.notifyAccountsChanged([]),
      notifyEvmAccountsChanged(),
      ...accountNotifications.map(accounts => accounts.notify()),
      backgroundState.multichainSessionDAppHandler?.notifyAllSessionsChanged()
    ])
    if (unlockPath.restoreZcashRuntime) restoreZcashDAppPermissionsAfterUnlock()
    await repairImportedLedgerNamedNearImplicitAddresses(password)
    return { success: true, credentialStatus, nativeV2Only: true }
  }

  const result = await backgroundZcashWalletRuntime.unlock(password, {
    allowMissingCredentialRecovery: true
  })
  mark?.('zcash-unlock')
  if (!result.success) return result
  if (result.recoveredWalletId && result.recoveredAccountId) {
    const selection = await credentialLifecycle.selectActiveAccount(
      result.recoveredWalletId,
      result.recoveredAccountId
    )
    if (selection.status === 'storage-v2-inactive') {
      throw new Error('Recovered wallet storage is unavailable')
    }
    mark?.('recover-selection')
  }
  const lastUserActivityAt = Date.now()
  try {
    if (!(await credentialSession.unlock(password, lastUserActivityAt, mark)))
      throw new Error('No active Wallet credential was found')
  } catch (error) {
    if (error instanceof CredentialAuthenticationError) throw new Error(error.message)
    throw error
  }
  const currentWalletId = useWalletStore.getState().currentWalletId
  const currentWallet = currentWalletId
    ? useWalletStore.getState().getWallet(currentWalletId)
    : null
  if (
    currentWalletId &&
    !isZcashHardwareKeySource(currentWallet?.keySource) &&
    !(await credentialSession.bindZcashCredential(currentWalletId))
  ) {
    await performWalletLockState()
    throw new Error('Unable to bind the Zcash credential session')
  }
  mark?.('zcash-binding-check')
  await synchronizeCurrentSoftwareWalletNetworkMetadata()
  await repairImportedLedgerNamedNearImplicitAddresses(password)
  mark?.('network-metadata')

  restoreZcashDAppPermissionsAfterUnlock()

  await SecureStorage.saveLastActivityTime()

  return { success: true, credentialStatus }
}

/**
 * Handle wallet lock event
 * Preserves dApp connections (EIP-1193 standard: lock ≠ disconnect)
 */
export async function beginWalletLockQuiesce(): Promise<
  { readonly success: true } | { readonly success: false; readonly error: unknown }
> {
  cancelNearAccessKeyWork()
  backgroundState.zcashRecoveryScopeVersion++
  backgroundState.walletLockCleanupPending = true
  void clearNoirAccountToken().catch(() => {})
  mempool.stop()
  void cancelDeviceInteractions('Wallet was locked. Review this action again.').catch(() => {})
  backgroundZcashWalletRuntime.beginLock()
  void credentialSession.lock().catch(() => {})
  syncScheduler.pauseForTx()
  syncScheduler.abortSync()
  const walletId = useWalletStore.getState().currentWalletId
  try {
    if (walletId && !(await syncScheduler.waitForWalletSyncIdle(walletId, 30_000))) {
      await getWorkerClient(walletId).reconcileWallet(true)
    }
    return { success: true }
  } catch (error) {
    return { success: false, error }
  }
}

export async function completeWalletLock(
  syncQuiesced: ReturnType<typeof beginWalletLockQuiesce>
): Promise<void> {
  try {
    const result = await syncQuiesced
    await accountContextTransition.runActiveOperation(performWalletLockState)
    backgroundState.walletLockCleanupPending = false
    if (!result.success) {
      console.warn('[Background] Wallet reconcile failed before lock; lock cleanup completed')
    }
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

export function handleWalletLock(): Promise<void> {
  const syncQuiesced = beginWalletLockQuiesce()
  return enqueueWalletSessionTransition(async () => {
    backgroundZcashWalletRuntime.beginLock()
    await credentialSession.lock().catch(() => {})
    await completeWalletLock(syncQuiesced)
  }).catch(async error => {
    await chrome.alarms
      .create(WALLET_AUTO_LOCK_ALARM, { when: Date.now() + 60_000 })
      .catch(() => {})
    throw error
  })
}

export async function performWalletLockState(): Promise<void> {
  mempool.stop()
  syncScheduler.pauseForTx()
  try {
    await clearNoirAccountToken()
    await cancelDeviceInteractions('Wallet was locked. Review this action again.')
    pendingRequestsManager.cancelAll()
    syncScheduler.abortSync()

    // Account restoration can still be in scheduler preflight after the scan
    // itself stops. Drain it before recreating workers, even if Zcash cleanup fails.
    const [zcashResult, syncIdleResult] = await Promise.allSettled([
      backgroundZcashWalletRuntime.lock(),
      syncScheduler.waitForActiveSyncIdle(30_000)
    ])

    const workerResults = await Promise.allSettled([
      backgroundState.swapActions?.invalidate(),
      credentialSession.lock(),
      confidentialFundingStore.clearAllSessions(),
      forwardKeyringRpcToOffscreen<boolean>('worker.recreate', { walletId: '__global_lock__' })
    ])
    const workerFailure = workerResults.find(result => result.status === 'rejected')
    if (workerFailure) {
      const offscreenAlive = await chrome.offscreen?.hasDocument?.().catch(() => true)
      if (offscreenAlive !== false) {
        throw new Error('Unable to confirm that all keyring Workers were locked')
      }
    }
    if (zcashResult.status === 'rejected') throw zcashResult.reason
    if (syncIdleResult.status === 'rejected') throw syncIdleResult.reason
    if (!syncIdleResult.value) throw new Error('Wallet sync did not stop before lock')

    dappHandler.clearPermissions()
    await dappHandler.notifyAccountsChanged([])
    await notifyEvmAccountsChanged()
    for (const accounts of accountNotifications) await accounts.notify()
    await backgroundState.multichainSessionDAppHandler?.notifyAllSessionsChanged()
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

export async function performKeyringRuntimesResetAfterCredentialChange(): Promise<void> {
  pendingRequestsManager.cancelAll()
  syncScheduler.abortSync()
  const [zcashResult, ...results] = await Promise.allSettled([
    backgroundZcashWalletRuntime.lock(),
    credentialSession.lock(),
    clearNoirAccountToken(),
    forwardKeyringRpcToOffscreen<boolean>('worker.recreate', {
      walletId: '__password_change__'
    })
  ])
  if (results.some(result => result.status === 'rejected')) {
    const offscreenAlive = await chrome.offscreen?.hasDocument?.().catch(() => true)
    if (offscreenAlive !== false) {
      throw new Error('Unable to confirm that all keyring Workers restarted after password change')
    }
  }
  if (zcashResult.status === 'rejected') throw zcashResult.reason
}

/**
 * Handle account switch event
 * Notifies all connected dApps about the account change
 */
export async function handleAccountSwitched({
  refreshPortfolio = true,
  generationId
}: { refreshPortfolio?: boolean; generationId?: string } = {}): Promise<void> {
  await cancelDeviceInteractions('Account changed. Review this action again.')
  try {
    const account = backgroundZcashWalletRuntime.getCurrentAccount()

    await Promise.allSettled([
      dappHandler.notifyAccountsChanged(
        account && isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')
          ? { transparent: account.addresses.transparent, shielded: account.addresses.shielded }
          : []
      ),
      notifyEvmAccountsChanged(),
      ...accountNotifications.map(accounts => accounts.notify()),
      backgroundState.multichainSessionDAppHandler?.notifyAllSessionsChanged()
    ])
    if (refreshPortfolio) {
      backgroundServices.balanceStore.refreshActive(undefined, { automatic: true }).catch(error => {
        console.warn('[Portfolio] Account refresh failed:', error)
      })
    }
  } catch (error) {
    console.warn('[Background] Account switch notification error:', error)
    await dappHandler.notifyAccountsChanged([]).catch(() => {})
    await notifyEvmAccountsChanged().catch(() => {})
    for (const accounts of accountNotifications) await accounts.notify()?.catch(() => {})
    await backgroundState.multichainSessionDAppHandler?.notifyAllSessionsChanged().catch(() => {})
  }
  await chrome.runtime
    .sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED', generationId })
    .catch(() => {})
}

/**
 * Handle dApp disconnect request
 * Removes connection from storage and clears permissions
 */
export async function handleDAppDisconnect(origin: string): Promise<boolean> {
  try {
    await cancelDeviceInteractions('dApp authorization changed. Review this action again.', false)
    await accountContextTransition.runActiveOperation(() => dappHandler.revokePermission(origin))
    return true
  } catch (error: any) {
    console.warn('Disconnect error:', error)
    throw error
  }
}
