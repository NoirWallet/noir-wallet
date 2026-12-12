import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { credentialSession } from './credential-session'
import { logger } from '@/lib/logger'
import { syncJobStore } from '@/lib/sync-job-store'
import { getWalletPersistenceQuarantine, hasWalletDb } from '@/lib/indexed-db'
import { clearSyncAbort, signalSyncAbort } from '@/lib/sync-abort'
import { waitForSharedPromise } from '@/lib/async-utils'
import { isRetryableWalletRpcError } from '@/core/zcash/wallet-core'
import { getWorkerClient } from '@/core/worker/client'
import { WALLET_CONFIG } from '@/config/wallet'
import { prepareWalletStoreForUse, useWalletStore } from '@/store/wallet-store'
import { useAccountDataStore } from '@/store/account-data-store'
import type { SyncOutcome } from './zcash-wallet-runtime'
import { hasPendingZcashTxForWallet } from '../core/wallet/pending-zcash-tx'
import { shouldResumeInterruptedSync } from './passive-sync-policy'
import { isRpcEndpointError } from '@/lib/errors'
import type { Network, SyncReason, ZcashBalance } from '@/types'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'

export type SyncStateSnapshot = {
  network?: Network
  syncEnabled?: boolean
  isSyncing: boolean
  syncProgress: number
  currentHeight?: number
  lastPersistedHeight?: number | null
  latestHeight?: number
  walletId?: string
  accountId?: string
  etaMs?: number | null
  syncReason?: SyncReason | null
  manualResyncRequired?: boolean
  transactionHistoryRefreshFailed?: boolean
  balance?: ZcashBalance | null
}

export const SYNC_KEEPALIVE_ALARM = 'sync-keepalive'
const SETTLEMENT_SYNC_BUDGET_MS = 15_000

function getWalletSyncKey(walletId?: string): string {
  return walletId || '_'
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function isZcashSyncEnabled(
  walletId: string,
  accountId?: string | null,
  network?: Network
): boolean {
  const state = useWalletStore.getState()
  const wallet = state.getWallet(walletId)
  const account = accountId
    ? wallet?.accounts.find(candidate => candidate.id === accountId)
    : wallet?.accounts[0]
  return !!account && isAccountNetworkEnabled(account, network ?? state.currentNetwork, 'zcash')
}

export class SyncScheduler {
  onPassiveSyncOutcome?: (status: SyncOutcome['status'], network: Network, walletId: string) => void
  private syncAbortFlags = new Map<string, boolean>()
  private syncAbortControllers = new Map<string, AbortController>()
  private cancelledPreflightWalletIds = new Set<string>()
  private preflightWalletIds = new Set<string>()
  private activeSyncPromises = new Map<string, Promise<SyncOutcome['status']>>()
  private checkpointQueue: Array<{
    walletId: string
    settlement: boolean
    execute: (signal: AbortSignal) => Promise<void>
  }> = []
  private activeCheckpointWalletId: string | null = null
  private activeCheckpointAbort: AbortController | null = null
  private activeSettlement = false
  private transactionCatchUps = new Map<string, Promise<SyncOutcome['status']>>()
  private settlementCatchUps = new Map<string, Promise<SyncOutcome['status']>>()
  private running = false
  private runningRoutine = false
  private readinessWait: { walletId: string; controller: AbortController } | null = null
  private pendingRetrigger = false
  private foregroundWalletId: string | null = null
  private runningWalletId: string | null = null
  private removedWalletIds = new Set<string>()
  private txPauseDepth = 0
  private pendingPassiveRun: {
    network: Network
    walletId: string
    accountId: string
  } | null = null
  private pendingHistoryWalletId: string | null = null
  private activeHistory: { walletId: string; controller: AbortController } | null = null
  private historyRetry: { walletId: string; timer: ReturnType<typeof setTimeout> } | null = null

  constructor() {
    backgroundZcashWalletRuntime.onSyncRequested = () => this.onRequestSync()
    backgroundZcashWalletRuntime.onSyncAbortRequested = walletId => this.abortSync(walletId)
  }

  isRunning(): boolean {
    return this.running || this.activeCheckpointWalletId !== null || this.checkpointQueue.length > 0
  }

  getForegroundWalletId(): string | null {
    const { currentWalletId } = useWalletStore.getState()
    return this.foregroundWalletId || currentWalletId
  }

  getSyncState(
    walletId?: string,
    accountId?: string,
    network = backgroundZcashWalletRuntime.getNetwork()
  ): SyncStateSnapshot {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    const targetWalletId = walletId ?? currentWalletId
    const targetAccountId = accountId ?? currentAccountId
    if (
      targetWalletId &&
      targetAccountId &&
      !isZcashSyncEnabled(targetWalletId, targetAccountId, network)
    ) {
      return {
        syncEnabled: false,
        isSyncing: false,
        syncProgress: 0,
        currentHeight: 0,
        lastPersistedHeight: null,
        latestHeight: 0,
        etaMs: null,
        syncReason: null,
        network,
        walletId: targetWalletId,
        accountId: targetAccountId
      }
    }
    const cached = targetWalletId
      ? useAccountDataStore.getState().getWalletSyncState(network, targetWalletId)
      : undefined
    return {
      isSyncing: cached?.isSyncing ?? false,
      network,
      syncProgress: cached?.syncProgress ?? 0,
      currentHeight: cached?.currentHeight ?? 0,
      lastPersistedHeight: cached?.lastPersistedHeight ?? null,
      latestHeight: cached?.latestHeight ?? 0,
      etaMs: cached?.etaMs ?? null,
      syncReason: cached?.syncReason ?? null,
      transactionHistoryRefreshFailed:
        targetWalletId && targetAccountId
          ? backgroundZcashWalletRuntime.hasTransactionHistoryRefreshFailure(
              targetWalletId,
              targetAccountId
            )
          : false,
      walletId: targetWalletId ?? undefined,
      accountId: targetAccountId ?? undefined,
      ...(targetWalletId && targetAccountId
        ? {
            balance: useAccountDataStore
              .getState()
              .getBalance(network, targetWalletId, targetAccountId)
          }
        : {})
    }
  }

  abortSync(walletId?: string): void {
    if (this.readinessWait && (!walletId || this.readinessWait.walletId === walletId)) {
      this.readinessWait.controller.abort()
    }
    if (!walletId || this.pendingHistoryWalletId === walletId) this.pendingHistoryWalletId = null
    if (this.historyRetry && (!walletId || this.historyRetry.walletId === walletId)) {
      clearTimeout(this.historyRetry.timer)
      this.historyRetry = null
    }
    if (!walletId || this.activeHistory?.walletId === walletId)
      this.activeHistory?.controller.abort()
    if (this.activeSettlement && (!walletId || this.activeCheckpointWalletId === walletId)) {
      this.activeCheckpointAbort?.abort()
    }
    const foregroundWalletId = this.getForegroundWalletId()
    if (!walletId || walletId === foregroundWalletId) {
      this.pendingRetrigger = false
      if (foregroundWalletId) {
        this.cancelledPreflightWalletIds.add(foregroundWalletId)
        backgroundZcashWalletRuntime.finishSyncPreflight(foregroundWalletId)
      }
    }
    if (walletId) {
      const key = getWalletSyncKey(walletId)
      this.syncAbortFlags.set(key, true)
      this.syncAbortControllers.get(key)?.abort()
      this.cancelledPreflightWalletIds.add(walletId)
      backgroundZcashWalletRuntime.finishSyncPreflight(walletId)
      signalSyncAbort(walletId).catch(() => {})
      logger.log('Sync abort requested', walletId)
    } else {
      for (const k of this.activeSyncPromises.keys()) {
        this.syncAbortFlags.set(k, true)
        this.syncAbortControllers.get(k)?.abort()
        this.cancelledPreflightWalletIds.add(k)
        backgroundZcashWalletRuntime.finishSyncPreflight(k)
        signalSyncAbort(k).catch(() => {})
      }
      if (this.runningWalletId) {
        const runningKey = getWalletSyncKey(this.runningWalletId)
        this.syncAbortFlags.set(runningKey, true)
        this.syncAbortControllers.get(runningKey)?.abort()
        this.cancelledPreflightWalletIds.add(this.runningWalletId)
        backgroundZcashWalletRuntime.finishSyncPreflight(this.runningWalletId)
        signalSyncAbort(this.runningWalletId).catch(() => {})
      }
      logger.log('Sync abort requested for all')
    }
  }

  abortAllSyncsForTx(): void {
    this.abortSync()
  }

  /**
   * Quiesce a wallet before its data is purged. The scheduler owns the running
   * sync loop, so it must stop and forget the wallet before deletion — otherwise
   * a re-trigger would re-init the wallet DB and "resurrect" the deleted wallet.
   */
  async prepareWalletRemoval(walletId: string): Promise<void> {
    this.removedWalletIds.add(walletId)
    if (this.foregroundWalletId === walletId) {
      this.foregroundWalletId = null
    }
    this.abortSync(walletId)
    if (!(await this.waitForWalletSyncIdle(walletId, 15_000))) {
      await this.cancelWalletRemoval(walletId)
      throw new Error('Wallet sync did not stop before removal')
    }
  }

  async prepareMetadataOnlyWalletRemoval(walletId: string): Promise<void> {
    this.removedWalletIds.add(walletId)
    if (this.foregroundWalletId === walletId) {
      this.foregroundWalletId = null
    }
    this.abortSync(walletId)
    if (!(await this.waitForWalletSyncIdle(walletId, 15_000))) {
      await this.cancelWalletRemoval(walletId)
      throw new Error('Wallet sync did not stop before removal')
    }
  }

  async cancelWalletRemoval(walletId: string): Promise<void> {
    this.removedWalletIds.delete(walletId)
    this.syncAbortFlags.delete(getWalletSyncKey(walletId))
    await clearSyncAbort(walletId).catch(() => {})
  }

  async prepareAccountRemoval(walletId: string): Promise<void> {
    this.abortSync(walletId)
    const [schedulerIdle, walletIdle] = await Promise.all([
      this.waitForActiveSyncIdle(15_000),
      this.waitForWalletSyncIdle(walletId, 15_000)
    ])
    if (!schedulerIdle || !walletIdle) {
      await this.cancelWalletRemoval(walletId)
      throw new Error('Wallet sync did not stop before account removal')
    }
  }

  pauseForTx(): void {
    this.txPauseDepth++
    this.activeHistory?.controller.abort()
    this.activeCheckpointAbort?.abort()
    this.yieldToPriorityWork()
    if (this.activeCheckpointWalletId !== null) {
      for (const controller of this.syncAbortControllers.values()) controller.abort()
    }
  }

  private yieldToPriorityWork(): void {
    if (this.activeCheckpointWalletId !== null) return
    if (this.running && !this.runningRoutine) this.pendingRetrigger = true
    this.readinessWait?.controller.abort()
    for (const controller of this.syncAbortControllers.values()) controller.abort()
  }

  resumeAfterTx(): void {
    if (this.txPauseDepth > 0) {
      this.txPauseDepth--
    }
    if (!this.checkpointQueue.length && this.pendingRetrigger) this.scheduleRun()
    else this.dispatchNext()
  }

  isTxPaused(): boolean {
    return this.txPauseDepth > 0
  }

  async waitForActiveSyncIdle(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (
        this.activeSyncPromises.size === 0 &&
        !this.activeHistory &&
        !this.running &&
        this.activeCheckpointWalletId === null
      )
        return true
      await sleep(200)
    }
    logger.warn('Timed out waiting for active sync to idle before tx')
    return false
  }

  async waitForWalletSyncIdle(walletId: string, timeoutMs: number): Promise<boolean> {
    const key = getWalletSyncKey(walletId)
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const schedulerActive = this.activeSyncPromises.has(key)
      const accountSyncing = backgroundZcashWalletRuntime.isWalletSyncing(walletId)
      if (
        !schedulerActive &&
        !accountSyncing &&
        this.activeCheckpointWalletId !== walletId &&
        this.activeHistory?.walletId !== walletId
      )
        return true
      await sleep(200)
    }
    logger.warn('Timed out waiting for wallet sync to idle before tx', walletId)
    return false
  }

  async quiesceWalletForMutation(
    walletId: string,
    timeoutMs = WALLET_CONFIG.SYNC.MAX_BLOCKING_WAIT_MS
  ): Promise<boolean> {
    this.abortSync(walletId)
    await signalSyncAbort(walletId).catch(() => {})
    return this.waitForWalletSyncIdle(walletId, timeoutMs)
  }

  onAccountSwitched(walletId: string): void {
    if (!isZcashSyncEnabled(walletId, useWalletStore.getState().currentAccountId)) {
      this.onZcashAccountUnavailable()
      return
    }
    this.pendingPassiveRun = null
    if (this.foregroundWalletId && this.foregroundWalletId !== walletId) {
      backgroundZcashWalletRuntime.finishSyncPreflight(this.foregroundWalletId)
    }
    this.cancelledPreflightWalletIds.delete(walletId)
    for (const key of this.activeSyncPromises.keys()) {
      if (key !== getWalletSyncKey(walletId)) {
        backgroundZcashWalletRuntime.abortSyncForWallet(key)
      }
    }
    this.abortNonCurrentSyncs(walletId)
    this.pendingRetrigger = true
    this.foregroundWalletId = walletId
    backgroundZcashWalletRuntime.notifySyncStarting(walletId)
    this.preflightWalletIds.add(walletId)
    this.scheduleRun()
  }

  onZcashAccountUnavailable(): void {
    this.abortSync()
    this.foregroundWalletId = null
    this.pendingRetrigger = false
  }

  onRequestSync(): void {
    this.pendingPassiveRun = null
    const { currentWalletId } = useWalletStore.getState()
    if (
      currentWalletId &&
      isZcashSyncEnabled(currentWalletId, useWalletStore.getState().currentAccountId)
    ) {
      this.foregroundWalletId = currentWalletId
      this.cancelledPreflightWalletIds.delete(currentWalletId)
    } else return
    this.scheduleRun()
  }

  requestPassiveSync(): boolean {
    const { currentWalletId, currentNetwork, currentAccountId } = useWalletStore.getState()
    if (
      !currentWalletId ||
      !currentAccountId ||
      this.isTxPaused() ||
      this.isRunning() ||
      this.removedWalletIds.has(currentWalletId) ||
      !isZcashSyncEnabled(currentWalletId, currentAccountId)
    )
      return false

    this.cancelledPreflightWalletIds.delete(currentWalletId)
    this.foregroundWalletId = currentWalletId
    this.pendingPassiveRun = {
      network: currentNetwork,
      walletId: currentWalletId,
      accountId: currentAccountId
    }
    this.scheduleRun()
    return true
  }

  async resumeInterrupted(): Promise<void> {
    const network = backgroundZcashWalletRuntime.getNetwork()
    const { wallets } = useWalletStore.getState()
    await Promise.all(
      wallets
        .filter(wallet =>
          wallet.accounts.some(account => isAccountNetworkEnabled(account, network, 'zcash'))
        )
        .map(wallet => getWorkerClient(wallet.id).reconcileWallet())
    )

    const allJobs = await chrome.storage.local.get('sync_jobs')
    const jobs: Record<string, any> = allJobs['sync_jobs'] || {}
    for (const [key, job] of Object.entries(jobs)) {
      if (job.status === 'running' && job.network === network) {
        console.log(`[Background] Marking orphaned running job as interrupted: ${key}`)
        job.status = 'interrupted'
        job.updatedAt = Date.now()
      }
    }
    await chrome.storage.local.set({ sync_jobs: jobs })

    const resumableJobs = await syncJobStore.getResumable(network)
    if (resumableJobs.length === 0) return

    const activeWalletIds = new Set(wallets.map(w => w.id))
    for (const job of resumableJobs) {
      if (!activeWalletIds.has(job.walletId)) {
        await syncJobStore.remove(job.walletId, network).catch(() => {})
        logger.log(`Removed orphaned sync job for deleted wallet`, job.walletId)
      }
    }

    const remaining = resumableJobs.filter(
      j => activeWalletIds.has(j.walletId) && isZcashSyncEnabled(j.walletId)
    )
    if (remaining.length === 0) return

    const staleMs = 24 * 60 * 60 * 1000
    const now = Date.now()
    const activeJobs = remaining.filter(j =>
      shouldResumeInterruptedSync({
        now,
        updatedAt: j.updatedAt,
        maxAgeMs: staleMs,
        resumeOnStartup: j.resumeOnStartup
      })
    )
    if (activeJobs.length === 0) return

    const { currentWalletId } = useWalletStore.getState()
    const fgWalletId = this.foregroundWalletId || currentWalletId
    if (!fgWalletId) return

    const hasCurrentWalletInterrupted = activeJobs.some(j => j.walletId === fgWalletId)
    if (!hasCurrentWalletInterrupted) return

    this.scheduleRun()
  }

  private abortNonCurrentSyncs(currentWalletId: string): void {
    const currentKey = getWalletSyncKey(currentWalletId)
    for (const key of this.activeSyncPromises.keys()) {
      if (key !== currentKey) {
        this.syncAbortFlags.set(key, true)
        this.syncAbortControllers.get(key)?.abort()
        signalSyncAbort(key).catch(() => {})
        logger.log('Account switched, preempting other wallet sync', currentWalletId)
      }
    }
    if (this.runningWalletId && this.runningWalletId !== currentWalletId) {
      const runningKey = getWalletSyncKey(this.runningWalletId)
      this.syncAbortFlags.set(runningKey, true)
      this.syncAbortControllers.get(runningKey)?.abort()
      signalSyncAbort(this.runningWalletId).catch(() => {})
    }
  }

  private scheduleRun(): void {
    this.pendingRetrigger = true
    if (this.activeSettlement) this.activeCheckpointAbort?.abort()
    this.dispatchNext()
  }

  private hasPriorityCheckpoint(): boolean {
    return this.checkpointQueue.some(step => !step.settlement)
  }

  private dispatchNext(): void {
    if (this.isTxPaused() || this.running || this.activeCheckpointWalletId !== null) return
    if (this.activeHistory) {
      if (this.pendingRetrigger || this.checkpointQueue.length)
        this.activeHistory.controller.abort()
      return
    }
    const priorityIndex = this.checkpointQueue.findIndex(step => !step.settlement)
    if (priorityIndex === -1 && this.pendingRetrigger) {
      this.run().catch(err => {
        console.warn('[SyncScheduler] run failed:', err)
      })
      return
    }
    const [step] = this.checkpointQueue.splice(Math.max(priorityIndex, 0), 1)
    if (step) {
      const controller = new AbortController()
      this.activeCheckpointWalletId = step.walletId
      this.activeCheckpointAbort = controller
      this.activeSettlement = step.settlement
      chrome.alarms.create(SYNC_KEEPALIVE_ALARM, { periodInMinutes: 0.4 })
      void step.execute(controller.signal).finally(() => {
        chrome.alarms.clear(SYNC_KEEPALIVE_ALARM)
        this.activeCheckpointWalletId = null
        this.activeCheckpointAbort = null
        this.activeSettlement = false
        this.dispatchNext()
      })
      return
    }
    const historyWalletId = this.pendingHistoryWalletId
    this.pendingHistoryWalletId = null
    if (
      !historyWalletId ||
      this.removedWalletIds.has(historyWalletId) ||
      useWalletStore.getState().currentWalletId !== historyWalletId ||
      backgroundZcashWalletRuntime.isLocked()
    )
      return
    if (this.historyRetry) {
      clearTimeout(this.historyRetry.timer)
      this.historyRetry = null
    }
    const history = { walletId: historyWalletId, controller: new AbortController() }
    this.activeHistory = history
    void backgroundZcashWalletRuntime
      .backfillTransparentHistory(historyWalletId, history.controller.signal)
      .then(retryAfterMs => {
        if (retryAfterMs === undefined || history.controller.signal.aborted) return
        this.historyRetry = {
          walletId: historyWalletId,
          timer: setTimeout(
            () => {
              this.historyRetry = null
              this.pendingHistoryWalletId ??= historyWalletId
              this.dispatchNext()
            },
            Math.min(2_147_483_647, Math.max(1_000, retryAfterMs))
          )
        }
      })
      .catch(() => logger.warn('Transparent history backfill failed', historyWalletId))
      .finally(() => {
        this.activeHistory = null
        this.dispatchNext()
      })
  }

  runRecoveryStep<T>(walletId: string, execute: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return this.enqueueCheckpoint(walletId, execute, false)
  }

  private enqueueCheckpoint<T>(
    walletId: string,
    execute: (signal: AbortSignal) => Promise<T>,
    settlement: boolean
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.checkpointQueue.push({
        walletId,
        settlement,
        execute: async signal => {
          try {
            resolve(await execute(signal))
          } catch (error) {
            reject(error)
          }
        }
      })
      if (!settlement) {
        if (this.activeSettlement) this.activeCheckpointAbort?.abort()
        this.yieldToPriorityWork()
      }
      this.dispatchNext()
    })
  }

  private yieldToTxPause(routine = false): boolean {
    if (
      this.txPauseDepth === 0 &&
      (this.activeCheckpointWalletId !== null || !this.hasPriorityCheckpoint())
    )
      return false
    if (!routine) this.pendingRetrigger = true
    return true
  }

  private async blockQuarantinedSync(walletId: string): Promise<boolean> {
    const network = backgroundZcashWalletRuntime.getNetwork()
    const quarantine = await getWalletPersistenceQuarantine(`${network}_${walletId}`)
    if (!quarantine?.snapshotQuarantined && !quarantine?.journalQuarantined) return false
    if (backgroundZcashWalletRuntime.canRecoverSyncJournal(quarantine)) return false

    const manualResyncRequired = await backgroundZcashWalletRuntime
      .isManualResyncRequired(network, walletId, quarantine)
      .catch(() => false)
    backgroundZcashWalletRuntime.finishSyncPreflight(walletId)
    this.preflightWalletIds.delete(walletId)
    useAccountDataStore.getState().setWalletSyncStateFor(network, walletId, {
      isSyncing: false,
      syncProgress: 0,
      lastPersistedHeight: undefined,
      etaMs: null,
      syncReason: 'wallet_state_error'
    })
    chrome.runtime
      .sendMessage({
        type: 'SYNC_PROGRESS',
        network,
        walletId,
        isSyncing: false,
        syncProgress: 0,
        lastPersistedHeight: null,
        etaMs: null,
        manualResyncRequired,
        syncReason: 'wallet_state_error'
      })
      .catch(() => {})
    return true
  }

  async run(): Promise<void> {
    if (this.activeHistory) {
      this.pendingRetrigger = true
      this.activeHistory.controller.abort()
      return
    }
    if (this.running || this.activeCheckpointWalletId !== null || this.hasPriorityCheckpoint()) {
      this.pendingRetrigger = true
      return
    }
    this.running = true
    chrome.alarms.create(SYNC_KEEPALIVE_ALARM, { periodInMinutes: 0.4 })

    try {
      do {
        if (this.yieldToTxPause()) return
        this.pendingRetrigger = false
        const passiveRun = this.pendingPassiveRun
        this.pendingPassiveRun = null
        const routine = passiveRun !== null
        this.runningRoutine = routine
        const hasCurrentScope = () => {
          if (!passiveRun) return true
          const { currentNetwork, currentWalletId, currentAccountId } = useWalletStore.getState()
          return (
            currentNetwork === passiveRun.network &&
            currentWalletId === passiveRun.walletId &&
            currentAccountId === passiveRun.accountId
          )
        }

        await prepareWalletStoreForUse()
        if (this.yieldToTxPause(routine)) return
        if (!hasCurrentScope()) continue
        const { currentWalletId: scheduledWalletId } = useWalletStore.getState()
        if (
          scheduledWalletId &&
          !isZcashSyncEnabled(scheduledWalletId, useWalletStore.getState().currentAccountId)
        )
          return
        if (
          scheduledWalletId &&
          !this.removedWalletIds.has(scheduledWalletId) &&
          (await this.blockQuarantinedSync(scheduledWalletId))
        ) {
          continue
        }

        await backgroundZcashWalletRuntime.initialize()
        if (this.yieldToTxPause(routine)) return
        if (!hasCurrentScope()) continue

        const hasUnlockSession = await credentialSession.hasUnlockSession()
        if (this.yieldToTxPause(routine)) return
        if (!hasCurrentScope()) continue
        if (!hasUnlockSession) {
          if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
          if (!routine) return
        }
        const active = useWalletStore.getState()
        const credentialWalletId = active.currentWalletId
        if (
          hasUnlockSession &&
          credentialWalletId &&
          backgroundZcashWalletRuntime.needsSyncCredential(credentialWalletId)
        ) {
          if (await this.blockQuarantinedSync(credentialWalletId)) continue
          if (!hasCurrentScope()) continue
          const wallet = active.getWallet(credentialWalletId)
          if (
            !wallet ||
            (!isZcashHardwareKeySource(wallet.keySource) &&
              !(await credentialSession.bindZcashCredential(credentialWalletId))) ||
            !(await backgroundZcashWalletRuntime.restoreFromCredentialSession(
              credentialWalletId,
              active.currentAccountId || undefined
            ))
          ) {
            logger.error('Sync: failed to restore the credential session')
            return
          }
        }
        if (this.yieldToTxPause(routine)) return

        const { currentWalletId, currentAccountId, wallets } = useWalletStore.getState()
        const fgWalletId = this.foregroundWalletId || currentWalletId
        const syncTarget = fgWalletId && !this.removedWalletIds.has(fgWalletId) ? fgWalletId : null

        if (
          syncTarget &&
          !hasUnlockSession &&
          !(await hasWalletDb(`${backgroundZcashWalletRuntime.getNetwork()}_${syncTarget}`))
        ) {
          return
        }

        if (syncTarget && this.cancelledPreflightWalletIds.has(syncTarget)) continue

        if (syncTarget) {
          const controller = new AbortController()
          this.readinessWait = { walletId: syncTarget, controller }
          let ready: boolean
          try {
            ready = await waitForSharedPromise(
              backgroundZcashWalletRuntime.waitForWalletReady(
                syncTarget,
                WALLET_CONFIG.SYNC.INIT_READY_TIMEOUT_MS
              ),
              controller.signal
            )
          } catch (error) {
            if (!controller.signal.aborted) throw error
            if (this.yieldToTxPause(routine)) return
            continue
          } finally {
            this.readinessWait = null
          }
          if (this.yieldToTxPause(routine)) return
          if (controller.signal.aborted) continue
          if (!ready) {
            if (routine) return
            logger.warn('Wallet not ready yet, scheduling sync retry', syncTarget)
            this.running = false
            chrome.alarms.clear(SYNC_KEEPALIVE_ALARM)
            setTimeout(() => this.scheduleRun(), WALLET_CONFIG.SYNC.INIT_RETRY_DELAY_MS)
            return
          }
        }
        if (this.yieldToTxPause(routine)) return

        if (syncTarget) {
          if (
            this.cancelledPreflightWalletIds.has(syncTarget) ||
            syncTarget !== this.getForegroundWalletId()
          ) {
            continue
          }
          if (await this.blockQuarantinedSync(syncTarget)) continue
          if (!hasCurrentScope()) continue
          const wallet = wallets.find(w => w.id === syncTarget)
          if (wallet && wallet.accounts.length > 0) {
            const accountId =
              syncTarget === currentWalletId && currentAccountId
                ? currentAccountId
                : wallet.accounts[0].id

            this.abortNonCurrentSyncs(syncTarget)
            logger.log(
              routine ? 'Sync periodic background' : 'Sync foreground',
              syncTarget,
              accountId
            )
            const status = await this.runSyncForWallet(
              syncTarget,
              accountId,
              routine,
              false,
              routine
            )
            if (passiveRun) {
              this.onPassiveSyncOutcome?.(status, passiveRun.network, passiveRun.walletId)
            }
          }
        }
      } while (this.pendingRetrigger)
    } finally {
      for (const walletId of this.preflightWalletIds) {
        backgroundZcashWalletRuntime.finishSyncPreflight(walletId)
      }
      this.preflightWalletIds.clear()
      this.running = false
      this.runningRoutine = false
      chrome.alarms.clear(SYNC_KEEPALIVE_ALARM)
      this.dispatchNext()
    }
  }

  async runTransactionCatchUp(
    network: Network,
    walletId: string,
    accountId: string
  ): Promise<SyncOutcome['status']> {
    if (this.isTxPaused()) return 'skipped'
    const key = JSON.stringify([network, walletId, accountId])
    const existing = this.transactionCatchUps.get(key)
    if (existing) return existing
    const catchUp = this.runRecoveryStep(walletId, async () => {
      if (
        this.removedWalletIds.has(walletId) ||
        network !== backgroundZcashWalletRuntime.getNetwork() ||
        !isZcashSyncEnabled(walletId, accountId)
      )
        return 'skipped' as const
      return this.runSyncForWallet(walletId, accountId, false, true)
    }).finally(() => this.transactionCatchUps.delete(key))
    this.transactionCatchUps.set(key, catchUp)
    return catchUp
  }

  async runTransactionSettlement(
    network: Network,
    walletId: string,
    accountId: string,
    requiredHeight: number | null
  ): Promise<SyncOutcome['status']> {
    const canSettle = () =>
      !this.removedWalletIds.has(walletId) &&
      network === backgroundZcashWalletRuntime.getNetwork() &&
      isZcashSyncEnabled(walletId, accountId)
    if (this.isTxPaused() || !canSettle()) return 'skipped'

    const key = JSON.stringify([network, walletId])
    let catchUp = this.settlementCatchUps.get(key)
    if (!catchUp) {
      catchUp = this.enqueueCheckpoint(
        walletId,
        async signal => {
          if (signal.aborted || !canSettle() || (await this.blockQuarantinedSync(walletId)))
            return 'skipped' as const
          if (signal.aborted || !canSettle()) return 'skipped' as const
          const status = await this.runSyncForWallet(
            walletId,
            accountId,
            walletId !== this.getForegroundWalletId(),
            true,
            false,
            requiredHeight,
            signal
          )
          return signal.aborted && status === 'completed' ? 'aborted' : status
        },
        true
      ).finally(() => this.settlementCatchUps.delete(key))
      this.settlementCatchUps.set(key, catchUp)
    }

    const status = await catchUp
    if (status !== 'completed' || !canSettle()) return status === 'completed' ? 'skipped' : status
    return requiredHeight != null &&
      backgroundZcashWalletRuntime.getWalletScannedHeight(walletId) < requiredHeight
      ? 'partial'
      : 'completed'
  }

  private async runSyncForWallet(
    walletId: string,
    accountId: string,
    passive = false,
    transaction = false,
    routine = false,
    settlementHeight?: number | null,
    checkpointSignal?: AbortSignal
  ): Promise<SyncOutcome['status']> {
    if (!isZcashSyncEnabled(walletId, accountId)) return 'skipped'
    const key = getWalletSyncKey(walletId)
    if (this.activeSyncPromises.has(key)) {
      return this.activeSyncPromises.get(key)!
    }
    if (this.yieldToTxPause(routine)) return 'skipped'

    const abortController = new AbortController()
    const signal = checkpointSignal
      ? AbortSignal.any([abortController.signal, checkpointSignal])
      : abortController.signal
    this.syncAbortFlags.set(key, false)
    this.syncAbortControllers.set(key, abortController)
    const promise = (async () => {
      await clearSyncAbort(walletId).catch(() => {})
      if (this.yieldToTxPause(routine) || signal.aborted) return 'skipped' as const
      if (this.syncAbortFlags.get(key)) {
        await signalSyncAbort(walletId).catch(() => {})
        return 'aborted' as const
      }
      return this.executeSync(
        walletId,
        accountId,
        passive,
        transaction,
        signal,
        routine,
        settlementHeight
      )
    })().finally(() => {
      this.activeSyncPromises.delete(key)
      if (this.syncAbortControllers.get(key) === abortController) {
        this.syncAbortControllers.delete(key)
      }
    })

    this.activeSyncPromises.set(key, promise)
    return promise
  }

  private async executeSync(
    walletId: string,
    accountId: string,
    passive: boolean,
    transaction: boolean,
    signal: AbortSignal,
    routine = false,
    settlementHeight?: number | null
  ): Promise<SyncOutcome['status']> {
    if (!isZcashSyncEnabled(walletId, accountId)) return 'skipped'
    this.runningWalletId = walletId
    try {
      await backgroundZcashWalletRuntime.ensureWalletReadyForSync(
        walletId,
        accountId,
        this.preflightWalletIds.has(walletId)
      )
      if (this.yieldToTxPause(routine) || signal.aborted) return 'skipped'

      const ready = await waitForSharedPromise(
        backgroundZcashWalletRuntime.waitForWalletReady(
          walletId,
          WALLET_CONFIG.SYNC.INIT_READY_TIMEOUT_MS
        ),
        signal
      ).catch(error => {
        if (signal.aborted) return false
        throw error
      })
      if (this.yieldToTxPause(routine) || signal.aborted) return 'skipped'
      if (!ready) {
        logger.warn('Sync skipped: wallet WASM not ready', walletId, accountId)
        return 'skipped'
      }

      const syncKey = getWalletSyncKey(walletId)
      const pendingOnChainTx = !routine && (await hasPendingZcashTxForWallet(walletId))
      if (this.yieldToTxPause(routine) || signal.aborted) return 'skipped'
      const isForegroundWallet = () =>
        walletId === (this.foregroundWalletId || useWalletStore.getState().currentWalletId)
      const refreshBalances = async (knownTip?: number) => {
        if (this.yieldToTxPause(routine) || signal.aborted || !isForegroundWallet()) return
        await backgroundZcashWalletRuntime
          .refreshBalances(walletId, true, {
            ...(routine ? { localOnly: true } : {}),
            knownTip,
            signal,
            canApply: () => !signal.aborted && isForegroundWallet()
          })
          .catch(() => {})
      }
      const syncResult = await backgroundZcashWalletRuntime.syncBlocks(
        () => signal.aborted || this.syncAbortFlags.get(syncKey) === true,
        walletId,
        accountId,
        {
          priority: passive ? 'background' : 'foreground',
          waitForTipAdvance: pendingOnChainTx || transaction,
          settlementHeight,
          signal,
          refreshBalancesBeforeCompletion: refreshBalances,
          ...(routine ? { routine: true } : {}),
          ...(passive
            ? {
                maxDurationMs: transaction
                  ? SETTLEMENT_SYNC_BUDGET_MS
                  : WALLET_CONFIG.SYNC.BACKGROUND_SYNC_BUDGET_MS
              }
            : {})
        }
      )

      if (syncResult.status === 'completed' || syncResult.status === 'partial') {
        if (syncResult.status === 'completed' && !signal.aborted && isForegroundWallet()) {
          this.pendingHistoryWalletId = walletId
        }
        if (syncResult.status === 'partial') await refreshBalances()
        if (!this.yieldToTxPause(routine) && !signal.aborted && isForegroundWallet()) {
          await backgroundZcashWalletRuntime
            .refreshWalletTransactionHistoriesFromWasm(walletId, { signal, localOnly: routine })
            .catch(() => {})
        }
      }

      return syncResult.status
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (isRetryableWalletRpcError(msg)) {
        logger.warn(`Sync skipped (retryable): ${msg}`, walletId, accountId, error)
        return 'skipped'
      }
      if (isRpcEndpointError(error)) {
        logger.warn(
          `Sync RPC failed before returning an outcome: ${msg}`,
          walletId,
          accountId,
          error
        )
        return 'failed'
      }
      logger.error('Sync failed:', walletId, accountId, error)
      return 'failed'
    } finally {
      if (this.runningWalletId === walletId) {
        this.runningWalletId = null
      }
    }
  }
}

export const syncScheduler = new SyncScheduler()

export class WalletSyncNotIdleError extends Error {
  constructor() {
    super('Wallet is syncing. Please try again after sync completes.')
  }
}

export async function withTxSyncPause<T>(
  walletId: string | undefined,
  operation: () => Promise<T>,
  timeoutMs = WALLET_CONFIG.SYNC.MAX_BLOCKING_WAIT_MS
): Promise<T> {
  return withSyncPriority(async () => {
    const idle = walletId
      ? await syncScheduler.waitForWalletSyncIdle(walletId, timeoutMs)
      : await syncScheduler.waitForActiveSyncIdle(timeoutMs)
    if (!idle) throw new WalletSyncNotIdleError()
    return operation()
  })
}

export async function withSyncPriority<T>(operation: () => Promise<T>): Promise<T> {
  syncScheduler.pauseForTx()
  try {
    return await operation()
  } finally {
    syncScheduler.resumeAfterTx()
  }
}
