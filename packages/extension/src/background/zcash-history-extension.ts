import { WALLET_CONFIG } from '@/config/wallet'
import type { ZcashAccountHistoryCoverage } from '@/core/worker/types'
import { getFullZcashRecoveryBirthdayHeight } from '@/core/wallet/birthday-height'
import { readWalletMetadata, saveZcashHistoryJob } from '@/lib/wallet-metadata-storage'
import {
  fullyScannedHistoryDays,
  getCommittedHistoryProgress,
  isHistoryJob,
  type ZcashHistoryJob,
  type ZcashHistoryStatus
} from '@/lib/zcash-history-extension'
import { flushWalletStore, useWalletStore } from '@/store/wallet-store'
import { syncScheduler } from './sync-scheduler'
import { withWalletRecovery, type RecoveryScope } from './zcash-recovery'
import { backgroundZcashWalletRuntime as runtime } from './zcash-wallet-runtime'

type RunningHistory = ZcashHistoryStatus & { job: ZcashHistoryJob }
const active = new Map<string, RunningHistory>()
const monthCache = new Map<string, { expires: number; scannedDays: string[] }>()

const scopeKey = (scope: RecoveryScope) =>
  JSON.stringify([scope.network, scope.walletId, scope.accountId])
const dayLabel = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10)

async function readJob(scope: RecoveryScope) {
  const snapshot = await readWalletMetadata()
  const account = snapshot?.state.wallets
    .find(wallet => wallet.id === scope.walletId)
    ?.accounts.find(item => item.id === scope.accountId)
  if (!account) throw new Error('Wallet account unavailable.')
  const job = account.networkHistoryJobs?.[scope.network]
  if (job == null) return null
  if (!isHistoryJob(job)) throw new Error('Saved history scan is unavailable.')
  return job
}

function save(scope: RecoveryScope, job: ZcashHistoryJob, previous: ZcashHistoryJob | null) {
  return saveZcashHistoryJob(
    scope.walletId,
    scope.accountId,
    scope.network,
    job,
    scope.isCurrent,
    previous
  )
}

export async function getHistoryStatus(scope: RecoveryScope): Promise<ZcashHistoryStatus> {
  await scope.assertCurrent()
  const running = active.get(scopeKey(scope))
  if (running) return { ...running }
  const coverage = await runtime.getAccountHistoryCoverage(scope.walletId, scope.accountId)
  return resolveHistoryStatus(scope, coverage, await readJob(scope))
}

async function resolveHistoryStatus(
  scope: RecoveryScope,
  coverage: ZcashAccountHistoryCoverage,
  job: ZcashHistoryJob | null
): Promise<ZcashHistoryStatus> {
  const origin =
    job?.state === 'running' || job?.state === 'paused' ? job.endExclusive : coverage.birthdayHeight
  const [start, minimum, end] = await Promise.all([
    runtime.getBlockTime(origin, scope.signal),
    runtime.getBlockTime(getFullZcashRecoveryBirthdayHeight(scope.network), scope.signal),
    runtime.getBlockTime(origin - 1, scope.signal)
  ])
  await scope.assertCurrent()
  return {
    startDay: dayLabel(start),
    endDay: dayLabel(end),
    minDay: dayLabel(minimum),
    compatible: coverage.compatible,
    compatibilityReason: coverage.compatibilityReason,
    job: job?.state === 'running' ? { ...job, state: 'paused' } : job
  }
}

export async function getHistoryMonth(scope: RecoveryScope, month: string) {
  await scope.assertCurrent()
  const { ranges } = await runtime.getAccountHistoryCoverage(scope.walletId, scope.accountId)
  const today = dayLabel(Date.now() / 1000)
  const cacheKey = JSON.stringify([scopeKey(scope), month, today, ranges])
  const cached = monthCache.get(cacheKey)
  if (cached && cached.expires > Date.now()) {
    await scope.assertCurrent()
    return { scannedDays: cached.scannedDays }
  }
  const monthStart = Date.parse(`${month}-01`) / 1000
  const nextMonth = new Date(monthStart * 1000)
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
  const end = Math.min(nextMonth.getTime() / 1000, Date.parse(today) / 1000)
  const coverageStart = ranges[0]?.startHeight
  const coverageFloor =
    coverageStart && monthStart < end
      ? await runtime.getMedianTimeBefore(scope.network, coverageStart, scope.signal)
      : monthStart
  await scope.assertCurrent()
  const first = Math.max(monthStart, Math.floor(coverageFloor / 86_400) * 86_400)
  const scannedDays = await fullyScannedHistoryDays(first, end, ranges, (utcSeconds, boundary) =>
    runtime.resolveHistoryDayHeight({
      network: scope.network,
      utcSeconds,
      boundary,
      signal: scope.signal
    })
  )
  await scope.assertCurrent()
  if (monthCache.size >= 24) monthCache.clear()
  monthCache.set(cacheKey, { expires: Date.now() + 60_000, scannedDays })
  return { scannedDays }
}

export async function resumeInterruptedHistoryScan(scope: RecoveryScope): Promise<void> {
  if (active.has(scopeKey(scope))) return
  await scope.assertCurrent()
  if ((await readJob(scope))?.state === 'running') await runHistoryScan(scope, undefined, true)
}

async function scan(scope: RecoveryScope, running: RunningHistory) {
  let batchSize: number = WALLET_CONFIG.SYNC.BATCH_MAX_BLOCKS
  while (running.job.nextHeight < running.job.endExclusive) {
    const { job } = running
    await scope.assertCurrent()
    const endExclusive = job.endExclusive - (job.nextHeight - job.startHeight)
    const startHeight = Math.max(job.startHeight, endExclusive - batchSize)
    const result = await syncScheduler.runRecoveryStep(scope.walletId, signal =>
      runtime.extendAccountHistoryBatch(
        scope.walletId,
        scope.accountId,
        { startHeight, endExclusive },
        job.startHeight,
        scope.assertCurrent,
        AbortSignal.any([signal, scope.signal])
      )
    )
    if (result === 'incompatible') {
      if (endExclusive - startHeight > 1) {
        batchSize = Math.floor((endExclusive - startHeight) / 2)
        continue
      }
      await save(scope, { ...job, state: 'incompatible' }, job)
      return
    }
    const committed = { ...job, nextHeight: job.nextHeight + endExclusive - startHeight }
    await save(scope, committed, job)
    running.job = committed
  }
  const { job } = running
  await syncScheduler.runRecoveryStep(scope.walletId, async schedulerSignal => {
    const signal = AbortSignal.any([schedulerSignal, scope.signal])
    await scope.assertCurrent()
    signal.throwIfAborted()
    const options = {
      localOnly: true,
      canApply: () => !signal.aborted && scope.isCurrent(),
      signal
    }
    await runtime.refreshBalances(scope.walletId, options)
    await runtime.refreshTransactionHistoryFromWasm(scope.walletId, scope.accountId, options)
    signal.throwIfAborted()
  })
  await scope.assertCurrent()
  useWalletStore
    .getState()
    .updateAccountInWallets(scope.walletId, scope.accountId, { birthdayHeight: job.startHeight })
  await flushWalletStore()
  await save(scope, { ...job, state: 'complete' }, job)
}

export function runHistoryScan(
  scope: RecoveryScope,
  day?: string,
  interruptedOnly = false
): Promise<ZcashHistoryStatus> {
  return new Promise((resolve, reject) => {
    const key = scopeKey(scope)
    void withWalletRecovery(scope.network, scope.walletId, async () => {
      await scope.assertCurrent()
      const previous = await readJob(scope)
      if (interruptedOnly && previous?.state !== 'running') {
        throw new Error('No interrupted history scan.')
      }
      const coverage = await syncScheduler.runRecoveryStep(scope.walletId, async signal => {
        await scope.assertCurrent()
        signal.throwIfAborted()
        const result = await runtime.getAccountHistoryCoverage(scope.walletId, scope.accountId)
        signal.throwIfAborted()
        return result
      })
      if (!coverage.compatible) throw new Error('This wallet requires a full resync.')
      const status = await resolveHistoryStatus(scope, coverage, previous)
      let job: ZcashHistoryJob
      if (day === undefined) {
        if (status.job?.state !== 'paused') throw new Error('No paused history scan.')
        job = {
          ...status.job,
          state: 'running',
          nextHeight: getCommittedHistoryProgress(
            status.job,
            coverage.birthdayHeight,
            coverage.ranges
          )
        }
      } else {
        if (status.job?.state === 'paused') throw new Error('Resume the existing history scan.')
        if (day < status.minDay || day > status.startDay) throw new Error('Select an earlier date.')
        const { birthdayHeight } = coverage
        const startHeight = await runtime.resolveHistoryDayHeight({
          network: scope.network,
          utcSeconds: Date.parse(day) / 1000,
          signal: scope.signal
        })
        if (
          startHeight >= birthdayHeight ||
          startHeight < getFullZcashRecoveryBirthdayHeight(scope.network)
        )
          throw new Error('Select an earlier date.')
        job = {
          state: 'running',
          targetDay: day,
          endDay: status.endDay,
          startHeight,
          endExclusive: birthdayHeight,
          nextHeight: startHeight
        }
      }
      await scope.assertCurrent()
      await save(scope, job, previous)
      const running = { ...status, job }
      active.set(key, running)
      resolve({ ...running })
      try {
        await scan(scope, running)
      } catch {
        if (scope.isCurrent()) {
          await save(scope, { ...running.job, state: 'paused' }, running.job).catch(() => {})
        }
      } finally {
        active.delete(key)
      }
    }).catch(reject)
  })
}
