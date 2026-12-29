import {
  mergeSyncJob,
  recoverSyncJobs,
  resolveSyncScan,
  syncJobPatch,
  type SyncJob,
  type SyncScanState
} from '@/core/zcash/sync-job'
import { SerialTaskQueue } from '@/lib/async-utils'
import type { Network } from '@/types'

const STORAGE_KEY = 'sync_jobs'
const writes = new SerialTaskQueue()
type Jobs = Record<string, SyncJob>

function jobKey(walletId: string, network: Network): string {
  return `${network}_${walletId}`
}

async function loadAll(): Promise<Jobs> {
  const data = await chrome.storage.local.get(STORAGE_KEY)
  return (data[STORAGE_KEY] as Jobs) || {}
}

function withJobs<T>(operation: (jobs: Jobs, save: () => Promise<void>) => Promise<T>): Promise<T> {
  return writes.run(async () => {
    const jobs = await loadAll()
    return operation(jobs, () => chrome.storage.local.set({ [STORAGE_KEY]: jobs }))
  })
}

function upsert(walletId: string, network: Network, patch: Partial<SyncJob>): Promise<SyncJob>
function upsert(
  walletId: string,
  network: Network,
  patch: (job: SyncJob | undefined) => Partial<SyncJob> | null
): Promise<SyncJob | null>
function upsert(
  walletId: string,
  network: Network,
  patch: Partial<SyncJob> | ((job: SyncJob | undefined) => Partial<SyncJob> | null)
): Promise<SyncJob | null> {
  return withJobs(async (jobs, save) => {
    const key = jobKey(walletId, network)
    const existing = jobs[key]
    const changes = typeof patch === 'function' ? patch(existing) : patch
    if (!changes) return null
    const updated = mergeSyncJob(walletId, network, existing, changes, Date.now())
    jobs[key] = updated
    await save()
    return updated
  })
}

export const syncJobStore = {
  async get(walletId: string, network: Network): Promise<SyncJob | null> {
    const jobs = await loadAll()
    return jobs[jobKey(walletId, network)] || null
  },

  upsert,

  prepareScan(walletId: string, network: Network, state: SyncScanState) {
    return withJobs(async (jobs, save) => {
      const key = jobKey(walletId, network)
      const job = jobs[key]
      const scan = resolveSyncScan(job, state)
      if (scan.interrupt) {
        const patch = syncJobPatch.interrupted(job, scan.lastPersistedHeight)
        if (patch) {
          jobs[key] = mergeSyncJob(walletId, network, job, patch, Date.now())
          await save().catch(() => {})
        }
      }
      return scan
    })
  },

  markRunning(
    walletId: string,
    accountId: string,
    network: Network,
    targetHeight: number,
    lastPersistedHeight: number,
    resumeOnStartup = true
  ): Promise<SyncJob> {
    return upsert(
      walletId,
      network,
      syncJobPatch.running(
        accountId,
        targetHeight,
        lastPersistedHeight,
        resumeOnStartup,
        Date.now()
      )
    )
  },

  async checkpoint(
    walletId: string,
    network: Network,
    lastPersistedHeight: number,
    batchCount: number
  ): Promise<void> {
    await upsert(walletId, network, { lastPersistedHeight, batchCount, status: 'running' })
  },

  async markCompleted(
    walletId: string,
    network: Network,
    scannedHeight?: number,
    targetHeight?: number
  ): Promise<void> {
    await upsert(walletId, network, job => syncJobPatch.completed(job, scannedHeight, targetHeight))
  },

  async markInterrupted(
    walletId: string,
    network: Network,
    lastPersistedHeight?: number
  ): Promise<void> {
    await upsert(walletId, network, job => syncJobPatch.interrupted(job, lastPersistedHeight))
  },

  async markFailed(walletId: string, network: Network): Promise<void> {
    await upsert(walletId, network, { status: 'failed' })
  },

  async markCatchUp(walletId: string, network: Network, accountId: string): Promise<void> {
    await upsert(walletId, network, job => syncJobPatch.catchUp(job, accountId))
  },

  recover(network: Network, activeWalletIds: ReadonlySet<string>): Promise<SyncJob[]> {
    return withJobs(async (jobs, save) => {
      const resumable = recoverSyncJobs(jobs, network, activeWalletIds, Date.now())
      await save()
      return resumable
    })
  },

  remove(walletId: string, network: Network): Promise<void> {
    return withJobs(async (jobs, save) => {
      delete jobs[jobKey(walletId, network)]
      await save()
    })
  }
}
