import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  runSpendabilitySnapshotRefresh,
  runWithSpendabilityRecovery,
  SPENDABILITY_REPAIR_STARTED_MESSAGE,
  SPENDABILITY_RESTART_REQUIRED_MESSAGE
} from '../../../src/background/chains/zcash/spendability-recovery.ts'
import {
  computePassiveSyncDelayMinutes,
  getPeriodicSyncGap,
  shouldResumeInterruptedSync
} from '../../../src/background/sync/passive-sync-policy.ts'
import { shouldMarkSyncJobInterrupted } from '../../../src/core/zcash/sync-job.ts'
import { WALLET_CONFIG } from '../../../src/config/wallet.ts'

const metadataError = () => new Error('WALLET_SPENDABILITY_INCONSISTENT')

test('spendability metadata retries through an active scan without resetting persistence', async () => {
  let calls = 0
  let recovered = false
  const result = await runWithSpendabilityRecovery({
    operation: async () => {
      if (++calls === 1) throw metadataError()
      return 42
    },
    isMetadataError: error => String(error).includes('WALLET_SPENDABILITY_INCONSISTENT'),
    isSyncing: async () => calls === 0,
    waitForSyncIdle: async () => true,
    recover: async () => {
      recovered = true
    }
  })
  assert.equal(result, 42)
  assert.equal(calls, 2)
  assert.equal(recovered, false)
})

test('stable spendability metadata failure reloads a snapshot once and requests catch-up', async () => {
  let attempted = false
  let reloads = 0
  let catchUps = 0
  await assert.rejects(
    runWithSpendabilityRecovery({
      operation: async () => {
        throw metadataError()
      },
      isMetadataError: error => String(error).includes('WALLET_SPENDABILITY_INCONSISTENT'),
      isSyncing: async () => false,
      waitForSyncIdle: async () => true,
      recover: () =>
        runSpendabilitySnapshotRefresh({
          hasAttempted: () => attempted,
          hasPersistedSnapshot: async () => true,
          markAttempted: () => {
            attempted = true
          },
          clearAttempt: () => {
            attempted = false
          },
          reloadPersistedSnapshot: async () => {
            reloads++
          },
          startCatchUpSync: () => {
            catchUps++
          }
        })
    }),
    { message: SPENDABILITY_REPAIR_STARTED_MESSAGE }
  )
  assert.equal(reloads, 1)
  assert.equal(catchUps, 1)
  assert.equal(attempted, true)
  await assert.rejects(
    runSpendabilitySnapshotRefresh({
      hasAttempted: () => attempted,
      hasPersistedSnapshot: async () => true,
      markAttempted: () => {},
      clearAttempt: () => {},
      reloadPersistedSnapshot: async () => {},
      startCatchUpSync: () => {}
    }),
    { message: SPENDABILITY_RESTART_REQUIRED_MESSAGE }
  )
})

test('idle probes wait for the remaining blocks while active transactions need just one', async () => {
  const updatedAt = 1_000
  const due = updatedAt + 10 * 25_000
  const inactiveDue = updatedAt + 100 * 25_000
  const state = {
    isWalletLocked: false,
    hasActivePage: true,
    hasPersistedSnapshot: true,
    currentHeight: 100,
    job: { status: 'completed', updatedAt, targetHeight: 100 },
    now: due - 1
  }
  const check = (changes, active = false) =>
    getPeriodicSyncGap({ ...state, ...changes, hasActiveTransactions: async () => active })
  assert.equal(await check({}), null)
  assert.equal(await check({}, true), 1)
  assert.equal(await check({ now: due }), 10)
  const locked = { isWalletLocked: true, now: inactiveDue - 1 }
  for (const inactive of [locked, { hasActivePage: false, now: inactiveDue - 1 }]) {
    assert.equal(await check(inactive, true), 1)
    assert.equal(await check(inactive), null)
    assert.equal(await check({ ...inactive, now: inactiveDue }), 100)
  }
  const paused = { ...locked, job: { status: 'paused', updatedAt, targetHeight: 110 } }
  assert.equal(await check(paused), 1)
  assert.equal(await check({ ...paused, hasPersistedSnapshot: false }, true), null)
  const lastProbe = { height: 108, observedAt: due }
  assert.equal(await check({ lastProbe, now: due + 49_999 }), null)
  assert.equal(await check({ lastProbe, now: due + 50_000 }), 10)
  assert.equal(await check({ job: { status: 'interrupted', updatedAt, targetHeight: 110 } }), 1)
})

test('the local sync alarm backs off from 30 seconds to two minutes on failures', () => {
  const schedule = {
    baseMinutes: WALLET_CONFIG.SYNC.BACKGROUND_POLL_MINUTES,
    maxMinutes: WALLET_CONFIG.SYNC.BACKGROUND_POLL_MAX_BACKOFF_MINUTES
  }
  assert.equal(computePassiveSyncDelayMinutes({ ...schedule, failureCount: 0 }), 0.5)
  assert.equal(computePassiveSyncDelayMinutes({ ...schedule, failureCount: 1 }), 1)
  assert.equal(computePassiveSyncDelayMinutes({ ...schedule, failureCount: 2 }), 2)
  assert.equal(computePassiveSyncDelayMinutes({ ...schedule, failureCount: 8 }), 2)
})

test('budgeted jobs do not resume at startup', () => {
  assert.equal(
    shouldResumeInterruptedSync({
      now: 2_000,
      updatedAt: 1_000,
      maxAgeMs: 10_000,
      resumeOnStartup: false
    }),
    false
  )
})

test('failed persistence or an uncommitted journal interrupts sync', () => {
  const state = {
    snapshotFailed: false,
    flushFailed: false,
    finalPersistFailed: false,
    skippedFinalPersist: false,
    hasPendingJournal: false
  }
  assert.equal(shouldMarkSyncJobInterrupted(state), false)
  assert.equal(shouldMarkSyncJobInterrupted({ ...state, finalPersistFailed: true }), true)
  assert.equal(shouldMarkSyncJobInterrupted({ ...state, flushFailed: true }), true)
  assert.equal(
    shouldMarkSyncJobInterrupted({ ...state, skippedFinalPersist: true, hasPendingJournal: true }),
    true
  )
})
