import { WALLET_CONFIG } from '@/config/wallet'
import type { SyncJob } from '@/core/zcash/sync-job'

export interface PeriodicSyncActivityState {
  isWalletLocked: boolean
  hasActivePage: boolean
  hasPersistedSnapshot: boolean
  currentHeight: number
  job: Pick<SyncJob, 'status' | 'updatedAt' | 'targetHeight'> | null
  lastProbe?: { height: number; observedAt: number }
  now: number
  hasActiveTransactions: () => Promise<boolean>
}

export interface PassiveSyncDelayOptions {
  baseMinutes: number
  maxMinutes: number
  failureCount: number
}

export interface InterruptedSyncResumeState {
  now: number
  updatedAt: number
  maxAgeMs: number
  resumeOnStartup?: boolean
}

export async function getPeriodicSyncGap(state: PeriodicSyncActivityState): Promise<number | null> {
  const { currentHeight, job, lastProbe, now, isWalletLocked } = state
  if (isWalletLocked && !state.hasPersistedSnapshot) return null
  if (job && job.status !== 'completed' && job.targetHeight > currentHeight) return 1
  if (await state.hasActiveTransactions().catch(() => false)) return 1

  const { SYNC } = WALLET_CONFIG
  const gap =
    !isWalletLocked && state.hasActivePage
      ? SYNC.BACKGROUND_MIN_GAP_BLOCKS
      : SYNC.INACTIVE_MIN_GAP_BLOCKS
  let observedAt = 0
  let height = currentHeight
  if (job?.status === 'completed') {
    observedAt = job.updatedAt
    height = job.targetHeight
  }
  if (
    lastProbe &&
    lastProbe.observedAt >= (job?.updatedAt ?? 0) &&
    Number.isSafeInteger(lastProbe.height)
  ) {
    observedAt = lastProbe.observedAt
    height = lastProbe.height
  }
  const remaining = gap - Math.max(0, height - currentHeight)
  const elapsed = now - observedAt
  if (observedAt > 0 && elapsed >= 0 && elapsed < remaining * SYNC.TARGET_BLOCK_INTERVAL_MS)
    return null
  return gap
}

export function computePassiveSyncDelayMinutes(options: PassiveSyncDelayOptions): number {
  const multiplier = 2 ** Math.max(0, Math.floor(options.failureCount))
  return Math.min(options.maxMinutes, options.baseMinutes * multiplier)
}

export function shouldResumeInterruptedSync(state: InterruptedSyncResumeState): boolean {
  return state.resumeOnStartup !== false && state.now - state.updatedAt < state.maxAgeMs
}
