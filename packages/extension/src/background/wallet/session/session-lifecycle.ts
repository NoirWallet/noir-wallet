import { cancelNearAccessKeyWork } from '../../network/near/access-key-lifecycle'
import { LatestAttempt, SerialTaskQueue } from '@/lib/async-utils'
import type { AccountContextTransitionCoordinator } from '../../account/account-context-transition'
import type { credentialSession } from './credential-session'
import type { syncScheduler } from '../../network/zcash/sync-scheduler'
import type { WalletUnlockResult } from './wallet-unlock'
import type { BackgroundZcashWalletRuntime } from '../../network/zcash/zcash-wallet-runtime'

interface RuntimeRestoreTarget {
  readonly walletId: string
  readonly accountId?: string
  readonly isHardware: boolean
}

interface WalletSessionLifecycleOptions {
  readonly authenticate: (password: string) => Promise<WalletUnlockResult>
  readonly resumePendingCleanup: () => Promise<void>
  readonly refreshReceiptsWhenReady: () => Promise<void>
  readonly runtime: Pick<
    BackgroundZcashWalletRuntime,
    'beginLock' | 'initialize' | 'isLocked' | 'lock' | 'restoreFromCredentialSession'
  >
  readonly credentials: Pick<
    typeof credentialSession,
    'bindZcashCredential' | 'hasUnlockSession' | 'lock'
  >
  readonly sync: Pick<
    typeof syncScheduler,
    'abortSync' | 'pauseForTx' | 'resumeAfterTx' | 'waitForActiveSyncIdle'
  >
  readonly accountContext: Pick<AccountContextTransitionCoordinator, 'runActiveOperation'>
  readonly loadRestoreTarget: () => Promise<RuntimeRestoreTarget | null>
  readonly reconcileWalletBeforeLock: () => Promise<unknown>
  readonly invalidateRecoveryScope: () => void
  readonly cancelKeystoneSigning: (reason: string) => void
  readonly cancelLedgerSigning: (reason: string) => Promise<void>
  readonly cancelPendingRequests: () => void
  readonly clearConfidentialSessions: () => Promise<void>
  readonly recreateKeyringWorkers: (
    scope: '__global_lock__' | '__password_change__'
  ) => Promise<unknown>
  readonly hasOffscreenDocument: () => Promise<boolean> | undefined
  readonly notifyWalletLocked: () => Promise<void>
  readonly scheduleLockRetry: () => Promise<void>
  readonly readLastActivityTime: () => Promise<number | null>
  readonly readAutoLockMs: () => Promise<number>
}

const LOCK_SIGNING_REASON = 'Wallet was locked. Review this action again.'
const SYNC_DRAIN_TIMEOUT_MS = 30_000

export class WalletSessionLifecycle {
  private readonly transitions = new SerialTaskQueue()
  private readonly restoreAttempt = new LatestAttempt()
  private sessionRestore: Promise<boolean> | null = null
  private pendingLocks = 0
  private lockCleanupFailed = false
  private runtimeCleanupDepth = 0

  constructor(private readonly options: WalletSessionLifecycleOptions) {}

  get isLockCleanupPending(): boolean {
    return this.pendingLocks > 0 || this.lockCleanupFailed
  }

  hasUnlockedRuntime(): boolean {
    return !this.options.runtime.isLocked() || this.isLockCleanupPending
  }

  runTransition<Result>(operation: () => Promise<Result>): Promise<Result> {
    return this.transitions.run(operation)
  }

  unlockWallet(password: string): Promise<WalletUnlockResult> {
    const { sync, accountContext } = this.options
    return this.runTransition(async () => {
      sync.pauseForTx()
      let result: WalletUnlockResult
      try {
        sync.abortSync()
        if (!(await sync.waitForActiveSyncIdle(SYNC_DRAIN_TIMEOUT_MS))) {
          throw new Error('Wallet sync is still stopping. Please try unlocking again.')
        }
        result = await accountContext.runActiveOperation(() => this.options.authenticate(password))
      } finally {
        sync.resumeAfterTx()
      }
      if (result.success) {
        await this.options.resumePendingCleanup()
        void this.options.refreshReceiptsWhenReady().catch(() => {})
      }
      return result
    })
  }

  restoreRuntimeFromSession(): Promise<boolean> {
    const { runtime, credentials, loadRestoreTarget } = this.options
    if (this.isLockCleanupPending || this.runtimeCleanupDepth > 0) return Promise.resolve(false)
    if (this.sessionRestore) return this.sessionRestore
    if (!runtime.isLocked()) return Promise.resolve(true)

    const attempt = this.restoreAttempt.begin()
    const isCurrent = () => this.restoreAttempt.isCurrent(attempt)
    const restore = (async () => {
      try {
        const target = await loadRestoreTarget()
        if (!target || !isCurrent()) return false
        if (!target.isHardware && !(await credentials.bindZcashCredential(target.walletId))) {
          return false
        }
        if (!isCurrent()) return false
        await runtime.initialize()
        if (!isCurrent()) return false
        const restored = await runtime.restoreFromCredentialSession(
          target.walletId,
          target.accountId
        )
        return restored && isCurrent()
      } catch (error) {
        if (!isCurrent()) return false
        throw error
      }
    })().finally(() => {
      if (this.sessionRestore === restore) this.sessionRestore = null
    })
    this.sessionRestore = restore
    return restore
  }

  lockIfOrphaned(): Promise<'active' | 'locked'> {
    return this.runTransition(async () => {
      if (await this.options.credentials.hasUnlockSession()) return 'active'
      if (this.hasUnlockedRuntime()) await this.completeLock(this.beginLock())
      return 'locked'
    })
  }

  lockIfExpired(): Promise<'active' | 'locked'> {
    return this.runTransition(async () => {
      const [hasSession, lastActivityTime, autoLockMs] = await Promise.all([
        this.options.credentials.hasUnlockSession(),
        this.options.readLastActivityTime(),
        this.options.readAutoLockMs()
      ])
      if (
        hasSession &&
        (autoLockMs === 0 ||
          (lastActivityTime !== null && lastActivityTime + autoLockMs > Date.now()))
      ) {
        return 'active'
      }
      if (hasSession || this.hasUnlockedRuntime()) await this.completeLock(this.beginLock())
      return 'locked'
    })
  }

  async lock(): Promise<void> {
    const quiesce = this.beginLock()
    try {
      await this.runTransition(async () => {
        this.options.runtime.beginLock()
        await this.options.credentials.lock().catch(() => {})
        await this.completeLock(quiesce)
      })
    } catch (error) {
      await this.options.scheduleLockRetry().catch(() => {})
      throw error
    }
  }

  private beginLock(): Promise<boolean> {
    const { sync, runtime, credentials } = this.options
    cancelNearAccessKeyWork()
    this.options.invalidateRecoveryScope()
    this.invalidateRestore()
    this.pendingLocks++
    this.options.cancelKeystoneSigning(LOCK_SIGNING_REASON)
    runtime.beginLock()
    void credentials.lock().catch(() => {})
    sync.pauseForTx()
    sync.abortSync()
    return this.options.reconcileWalletBeforeLock().then(
      () => true,
      () => false
    )
  }

  private async completeLock(reconciled: Promise<boolean>): Promise<void> {
    try {
      const reconciliationSucceeded = await reconciled
      await this.options.accountContext.runActiveOperation(() => this.lockRuntimeState())
      this.lockCleanupFailed = false
      if (!reconciliationSucceeded) {
        console.warn('[Background] Wallet reconcile failed before lock; lock cleanup completed')
      }
    } catch (error) {
      this.lockCleanupFailed = true
      throw error
    } finally {
      this.pendingLocks--
      this.options.sync.resumeAfterTx()
    }
  }

  async lockRuntimeState(): Promise<void> {
    const { sync, runtime, credentials } = this.options
    this.invalidateRestore()
    this.runtimeCleanupDepth++
    sync.pauseForTx()
    try {
      this.options.cancelKeystoneSigning(LOCK_SIGNING_REASON)
      await this.options.cancelLedgerSigning(LOCK_SIGNING_REASON)
      this.options.cancelPendingRequests()
      sync.abortSync()

      const [zcashResult, syncIdleResult] = await Promise.allSettled([
        runtime.lock(),
        sync.waitForActiveSyncIdle(SYNC_DRAIN_TIMEOUT_MS)
      ])
      const workerResults = await Promise.allSettled([
        credentials.lock(),
        this.options.clearConfidentialSessions(),
        this.options.recreateKeyringWorkers('__global_lock__')
      ])
      await this.requireWorkerCleanup(
        workerResults,
        'Unable to confirm that all keyring Workers were locked'
      )
      if (zcashResult.status === 'rejected') throw zcashResult.reason
      if (syncIdleResult.status === 'rejected') throw syncIdleResult.reason
      if (!syncIdleResult.value) throw new Error('Wallet sync did not stop before lock')

      await this.options.notifyWalletLocked()
    } finally {
      this.runtimeCleanupDepth--
      sync.resumeAfterTx()
    }
  }

  async resetAfterCredentialChange(): Promise<void> {
    const { sync, runtime, credentials } = this.options
    cancelNearAccessKeyWork()
    this.invalidateRestore()
    this.runtimeCleanupDepth++
    try {
      this.options.cancelPendingRequests()
      sync.abortSync()
      const [zcashResult, ...workerResults] = await Promise.allSettled([
        runtime.lock(),
        credentials.lock(),
        this.options.recreateKeyringWorkers('__password_change__')
      ])
      await this.requireWorkerCleanup(
        workerResults,
        'Unable to confirm that all keyring Workers restarted after password change'
      )
      if (zcashResult.status === 'rejected') throw zcashResult.reason
    } finally {
      this.runtimeCleanupDepth--
    }
  }

  private invalidateRestore(): void {
    this.restoreAttempt.invalidate()
    this.sessionRestore = null
  }

  private async requireWorkerCleanup(
    results: readonly PromiseSettledResult<unknown>[],
    errorMessage: string
  ): Promise<void> {
    if (!results.some(result => result.status === 'rejected')) return
    const offscreenAlive = await this.options.hasOffscreenDocument()?.catch(() => true)
    if (offscreenAlive !== false) throw new Error(errorMessage)
  }
}
