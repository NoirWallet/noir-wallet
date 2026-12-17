import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  runSpendabilitySnapshotRefresh,
  runWithSpendabilityRecovery,
  SPENDABILITY_REPAIR_STARTED_MESSAGE,
  SPENDABILITY_RESTART_REQUIRED_MESSAGE
} from '../../../src/core/wallet/spendability-recovery.ts'
import {
  computePassiveSyncDelayMinutes,
  shouldRequestPeriodicSync,
  shouldResumeInterruptedSync
} from '../../../src/background/passive-sync-policy.ts'
import { shouldMarkSyncJobInterrupted } from '../../../src/lib/sync-job-store.ts'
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

test('a routine scan accelerates only an unlocked wallet with work and a new block', async () => {
  const state = {
    isSchedulerRunning: false,
    isWalletLocked: true,
    hasPersistedSnapshot: true,
    currentHeight: 100,
    networkHeight: 100,
    lagObservedAt: 1_000,
    now: 2_000,
    minBlockGap: WALLET_CONFIG.SYNC.BACKGROUND_MIN_GAP_BLOCKS,
    maxLagMs: WALLET_CONFIG.SYNC.ROUTINE_MAX_LAG_MS
  }
  const check = (changes, active = false) =>
    shouldRequestPeriodicSync({ ...state, ...changes, hasActiveTransactions: async () => active })
  assert.equal(await check({ isWalletLocked: false }, true), false)
  assert.equal(await check({ hasPersistedSnapshot: false, networkHeight: 120 }), false)
  assert.equal(await check({ networkHeight: 101 }, true), false)
  assert.equal(await check({ networkHeight: 101, isWalletLocked: false }, true), true)
  assert.equal(await check({ networkHeight: 103, isWalletLocked: false }), false)
  assert.equal(await check({ networkHeight: 104 }), true)
  const afterLagWindow = state.lagObservedAt + state.maxLagMs
  assert.equal(await check({ networkHeight: 101, now: afterLagWindow }), true)
  assert.equal(await check({ now: afterLagWindow }), false)
  assert.equal(await check({ networkHeight: 120, isSchedulerRunning: true }), false)
})

test('passive probes start at 30 seconds and back off to two minutes', () => {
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
