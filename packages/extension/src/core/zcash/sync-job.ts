import type { Network, SyncReason } from '@/types'
import { WALLET_CONFIG } from '@/config/wallet'

export interface SyncJob {
  walletId: string
  accountId: string
  network: Network
  targetHeight: number
  lastPersistedHeight: number
  status: 'running' | 'paused' | 'interrupted' | 'completed' | 'failed'
  updatedAt: number
  startedAt: number
  batchCount: number
  persistFailures: string[]
  reason?: SyncReason
  resumeOnStartup?: boolean
}

export interface SyncJobCompletionState {
  snapshotFailed: boolean
  flushFailed: boolean
  finalPersistFailed: boolean
  skippedFinalPersist: boolean
  hasPendingJournal: boolean
}

export function shouldMarkSyncJobInterrupted(state: SyncJobCompletionState): boolean {
  return (
    state.snapshotFailed ||
    state.flushFailed ||
    state.finalPersistFailed ||
    (state.skippedFinalPersist && state.hasPendingJournal)
  )
}

export function mergeSyncJob(
  walletId: string,
  network: Network,
  existing: SyncJob | undefined,
  patch: Partial<SyncJob>,
  now: number
): SyncJob {
  return {
    walletId,
    accountId: patch.accountId || existing?.accountId || '',
    network,
    targetHeight: patch.targetHeight ?? existing?.targetHeight ?? 0,
    lastPersistedHeight: patch.lastPersistedHeight ?? existing?.lastPersistedHeight ?? 0,
    status: patch.status ?? existing?.status ?? 'running',
    updatedAt: now,
    startedAt: patch.startedAt ?? existing?.startedAt ?? now,
    batchCount: patch.batchCount ?? existing?.batchCount ?? 0,
    persistFailures: patch.persistFailures ?? existing?.persistFailures ?? [],
    reason: patch.reason ?? existing?.reason,
    resumeOnStartup: patch.resumeOnStartup ?? existing?.resumeOnStartup
  }
}

export const syncJobPatch = {
  running(
    accountId: string,
    targetHeight: number,
    lastPersistedHeight: number,
    resumeOnStartup: boolean,
    startedAt: number
  ): Partial<SyncJob> {
    return {
      accountId,
      targetHeight,
      lastPersistedHeight,
      status: 'running',
      startedAt,
      batchCount: 0,
      persistFailures: [],
      resumeOnStartup
    }
  },

  catchUp(job: SyncJob | undefined, accountId: string): Partial<SyncJob> {
    const status =
      !job || job.status === 'completed'
        ? 'paused'
        : job.status === 'failed'
          ? 'interrupted'
          : job.status
    return { accountId, status, resumeOnStartup: true }
  },

  completed(
    job: SyncJob | undefined,
    scannedHeight?: number,
    targetHeight?: number
  ): Partial<SyncJob> | null {
    const threshold = WALLET_CONFIG.SYNC.SILENT_SYNC_THRESHOLD_BLOCKS
    if (scannedHeight != null && targetHeight != null && scannedHeight < targetHeight - threshold) {
      return syncJobPatch.interrupted(job, scannedHeight)
    }
    return {
      status: 'completed',
      ...(scannedHeight != null ? { lastPersistedHeight: scannedHeight } : {}),
      ...(targetHeight != null ? { targetHeight } : {})
    }
  },

  interrupted(job: SyncJob | undefined, lastPersistedHeight?: number): Partial<SyncJob> | null {
    if (job?.status !== 'running' && job?.status !== 'completed') return null
    return {
      status: 'interrupted',
      ...(lastPersistedHeight != null ? { lastPersistedHeight } : {})
    }
  }
}

export interface SyncScanState {
  hasPendingJournal: boolean
  recoveredJournal: boolean
  hasPersistedSnapshot: boolean
  hasCleanScanSummary: boolean
  fullyScannedHeight: number
  latestHeight: number
  lastPersistedHeight?: number
}

export function resolveSyncScan(job: SyncJob | undefined, state: SyncScanState) {
  const matchesSnapshot =
    !state.hasPendingJournal && job?.lastPersistedHeight === state.fullyScannedHeight
  const completed = job?.status === 'completed'
  const behind =
    state.fullyScannedHeight < state.latestHeight - WALLET_CONFIG.SYNC.SILENT_SYNC_THRESHOLD_BLOCKS
  let height = state.lastPersistedHeight
  if (!state.recoveredJournal) {
    if (matchesSnapshot && (completed || job?.status === 'paused'))
      height ??= state.fullyScannedHeight
    if (
      !state.hasPersistedSnapshot ||
      !state.hasCleanScanSummary ||
      height === undefined ||
      !Number.isSafeInteger(height) ||
      height <= 0 ||
      height > state.fullyScannedHeight
    )
      height = undefined
  }
  return {
    lastPersistedHeight: height,
    canPauseBeforeScan: state.hasPersistedSnapshot && matchesSnapshot && completed && !behind,
    interrupt: completed && (state.hasPendingJournal || behind)
  }
}

export function recoverSyncJobs(
  jobs: Record<string, SyncJob>,
  network: Network,
  activeWalletIds: ReadonlySet<string>,
  now: number
): SyncJob[] {
  const resumable: SyncJob[] = []
  for (const [key, job] of Object.entries(jobs)) {
    if (job.network !== network) continue
    if (job.status === 'running') {
      job.status = 'interrupted'
      job.updatedAt = now
    }
    if (job.status !== 'paused' && job.status !== 'interrupted') continue
    if (activeWalletIds.has(job.walletId)) resumable.push(job)
    else delete jobs[key]
  }
  return resumable
}
