import { expect, test } from '@playwright/test'
import {
  advanceMonitorState,
  createEmptySnapshot,
  markNotificationSent,
  REMINDER_INTERVAL_MS
} from '../src/alert-state'
import { getMonitorTargets } from '../src/registry'
import { resultKey, type ProbeResult } from '../src/types'

const failures = getMonitorTargets().map(
  (target): ProbeResult => ({
    chainId: target.chainId,
    chain: target.chain,
    network: target.network,
    targetId: target.id,
    targetLabel: target.label,
    check: 'GetLatestBlock',
    outcome: 'failure',
    attempts: 3,
    elapsedMs: 8000,
    error: 'Timed out after 8000ms'
  })
)
const mainnet = failures.filter(item => item.network === 'mainnet')
const testnet = failures.filter(item => item.network === 'testnet')
const minute = 60_000

test('counts distinct nodes per network and groups interfaces without counting latency or retries', () => {
  const observations: ProbeResult[] = [
    ...testnet,
    ...mainnet.slice(0, 3),
    { ...mainnet[0], check: 'GetAddressUtxos' },
    { ...mainnet[0], check: 'GetMempoolStream' },
    { ...mainnet[4], outcome: 'success', attempts: 1, elapsedMs: 3000 },
    { ...mainnet[5], outcome: 'success', attempts: 2, elapsedMs: 100 }
  ]
  const first = advanceMonitorState(createEmptySnapshot(), observations, 1)
  const second = advanceMonitorState(first.snapshot, observations, 2)
  expect(second.notifications).toEqual([])
  const additional: ProbeResult = { ...mainnet[3], check: 'GetTaddressTransactions' }
  const third = advanceMonitorState(second.snapshot, [additional], 3)
  expect(third.notifications).toEqual([])
  const confirmed = advanceMonitorState(third.snapshot, [additional], 4)
  expect(confirmed.notifications).toMatchObject([
    {
      chainId: 'zcash-mainnet',
      kind: 'opened',
      level: 'WARN',
      failed: 4,
      counts: { rpc: 3, bonsai: 2, mempool: 1 }
    }
  ])
})

test('retries unsent alerts, escalates immediately and reminds hourly until confirmed recovery', () => {
  const outage = mainnet.slice(0, 4)
  const initial = advanceMonitorState(createEmptySnapshot(), outage, 0)
  const opened = advanceMonitorState(initial.snapshot, outage, 1)
  const retry = advanceMonitorState(opened.snapshot, outage, 2)
  expect(retry.notifications[0].kind).toBe('opened')
  let snapshot = markNotificationSent(retry.snapshot, retry.notifications[0], 2)
  const escalation = advanceMonitorState(snapshot, mainnet.slice(4, 6), 3)
  expect(escalation.notifications).toMatchObject([{ kind: 'escalated', level: 'ERROR', failed: 6 }])
  snapshot = markNotificationSent(escalation.snapshot, escalation.notifications[0], 3)
  expect(advanceMonitorState(snapshot, outage, REMINDER_INTERVAL_MS + 2).notifications).toEqual([])
  const reminder = advanceMonitorState(snapshot, outage, REMINDER_INTERVAL_MS + 3)
  expect(reminder.notifications[0].kind).toBe('reminder')
  snapshot = markNotificationSent(
    reminder.snapshot,
    reminder.notifications[0],
    REMINDER_INTERVAL_MS + 3
  )
  const healthy = mainnet
    .slice(3, 6)
    .map(item => ({ ...item, outcome: 'success' as const, attempts: 1, elapsedMs: 100 }))
  const once = advanceMonitorState(snapshot, healthy, REMINDER_INTERVAL_MS + 4)
  expect(once.notifications).toEqual([])
  const unrelated = advanceMonitorState(once.snapshot, [mainnet[0]], REMINDER_INTERVAL_MS + 5)
  expect(unrelated.notifications).toEqual([])
  const recovered = advanceMonitorState(unrelated.snapshot, healthy, REMINDER_INTERVAL_MS + 6)
  expect(recovered.notifications).toMatchObject([{ kind: 'recovery', failed: 3 }])
  snapshot = markNotificationSent(
    recovered.snapshot,
    recovered.notifications[0],
    REMINDER_INTERVAL_MS + 6
  )
  expect(advanceMonitorState(snapshot, healthy, REMINDER_INTERVAL_MS + 7).notifications).toEqual([])
})

test('alerts on a total outage without waiting for a second round', () => {
  const { notifications } = advanceMonitorState(createEmptySnapshot(), failures, 1)
  expect(notifications).toMatchObject([
    { kind: 'opened', level: 'CRITICAL', failed: mainnet.length }
  ])
})

test('backs off repeat failures and requires fresh evidence to stop checking a recovered interface', () => {
  const failure = mainnet[0]
  const key = resultKey(failure)
  let snapshot = createEmptySnapshot()
  for (const [time, next] of [
    [0, 2],
    [2, 4],
    [10, 15],
    [60, 75]
  ]) {
    snapshot = advanceMonitorState(snapshot, [failure], time * minute).snapshot
    expect(snapshot.checks[key].nextRetryAt).toBe(next * minute)
  }
  const healthy = { ...failure, outcome: 'success' as const, attempts: 1, elapsedMs: 100 }
  snapshot = advanceMonitorState(snapshot, [healthy], 75 * minute).snapshot
  expect(snapshot.checks[key].nextRetryAt).toBe(77 * minute)
  snapshot = advanceMonitorState(
    snapshot,
    [{ ...failure, outcome: 'skipped' }],
    77 * minute
  ).snapshot
  expect(snapshot.checks[key].nextRetryAt).toBe(79 * minute)
  snapshot = advanceMonitorState(snapshot, [healthy], 79 * minute).snapshot
  expect(snapshot.checks[key].nextRetryAt).toBeUndefined()
})
