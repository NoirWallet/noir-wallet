/** Durable, bounded collector outbox owned by the background service worker. */
import { fetchJsonWithTimeout, jsonRequestInit } from '@/lib/fetch-utils'
import { CUSTOM_ANALYTICS_CONFIG } from '../../config/analytics.ts'
import { encryptAnalyticsPayload } from './crypto.ts'
import {
  addAnalyticsOutboxEntry,
  parseAnalyticsOutbox,
  settleAnalyticsOutboxBatch,
  type AnalyticsOutboxState
} from './outbox.ts'
import { getRheaAnalyticsConsent, RHEA_ANALYTICS_CONSENT_KEY } from './preferences.ts'
import type { AnalyticsEventPayload } from './types.ts'

export const ANALYTICS_OUTBOX_ALARM = 'analytics-collector-outbox'
const STORAGE_KEY = 'analytics_collector_outbox_v1'
const FLUSH_DELAY_MS = 2_000
const RETRY_DELAY_MS = 15_000
const FETCH_TIMEOUT_MS = 10_000
const MAX_BATCH_SIZE = 20
const MAX_RECENT_DELIVERIES = 500

let state: { consent: string; outbox: AnalyticsOutboxState } | null = null
let operationQueue: Promise<unknown> = Promise.resolve()
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushAt: number | null = null
let isFlushing = false
let observesConsent = false
let activeAbortController: AbortController | null = null
const recentDeliveredKeys = new Set<string>()

function rememberDeliveredKeys(keys: readonly string[]): void {
  for (const key of keys) {
    recentDeliveredKeys.delete(key)
    recentDeliveredKeys.add(key)
    if (recentDeliveredKeys.size > MAX_RECENT_DELIVERIES) {
      const oldest = recentDeliveredKeys.values().next().value
      if (oldest) recentDeliveredKeys.delete(oldest)
    }
  }
}

function runOutboxOperation<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationQueue.then(operation, operation)
  operationQueue = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

async function loadOutbox(consent: string): Promise<AnalyticsOutboxState> {
  if (state?.consent === consent) return state.outbox
  const result = await chrome.storage.local.get(STORAGE_KEY)
  const stored = result[STORAGE_KEY]
  const outbox = parseAnalyticsOutbox(stored?.consent === consent ? stored : undefined, Date.now())
  state = { consent, outbox }
  return outbox
}

async function saveOutbox(consent: string, outbox: AnalyticsOutboxState): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: { ...outbox, consent } })
  state = { consent, outbox }
}

function scheduleFlush(delayMs: number): void {
  const nextAt = Date.now() + delayMs
  if (flushTimer && flushAt !== null && flushAt <= nextAt) return
  if (flushTimer) clearTimeout(flushTimer)
  flushAt = nextAt
  flushTimer = setTimeout(() => {
    flushTimer = null
    flushAt = null
    void flushAnalyticsOutbox().catch(() => {})
  }, delayMs)
  // An alarm survives service-worker suspension; the timer handles the fast path.
  void chrome.alarms?.create(ANALYTICS_OUTBOX_ALARM, { delayInMinutes: 1 }).catch(() => {})
}

function cancelScheduledFlush(): void {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
  flushAt = null
  void chrome.alarms?.clear(ANALYTICS_OUTBOX_ALARM).catch(() => {})
}

async function hashIdempotencyKey(name: string, key: string): Promise<string> {
  const data = new TextEncoder().encode(`${name}:${key}`)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Queues an event for collector delivery without exposing delivery state to callers. */
export async function enqueueAnalyticsEvent(
  consent: string,
  payload: AnalyticsEventPayload,
  idempotencyKey?: string
): Promise<void> {
  if (!CUSTOM_ANALYTICS_CONFIG.cryptoPassword) return
  const key = idempotencyKey
    ? await hashIdempotencyKey(payload.event_name, idempotencyKey)
    : undefined
  const now = Date.now()
  await runOutboxOperation(async () => {
    const current = await loadOutbox(consent)
    if ((await getRheaAnalyticsConsent()) !== consent) return
    if (key && recentDeliveredKeys.has(key)) return
    const result = addAnalyticsOutboxEntry(
      current,
      { id: crypto.randomUUID(), payload, idempotencyKey: key, attempts: 0, createdAt: now },
      now
    )
    if (result.result === 'full') scheduleFlush(0)
    if (result.result !== 'added') return
    await saveOutbox(consent, result.state)
    if ((await getRheaAnalyticsConsent()) === consent) {
      scheduleFlush(result.state.entries.length >= MAX_BATCH_SIZE ? 0 : FLUSH_DELAY_MS)
    }
  })
}

/** Rehydrate pending events after worker startup. The background should call this once. */
export async function initializeAnalyticsOutbox(): Promise<void> {
  if (!observesConsent) {
    chrome.storage.onChanged?.addListener((changes, areaName) => {
      const change = changes[RHEA_ANALYTICS_CONSENT_KEY]
      if (areaName === 'local' && change && !change.newValue) {
        void clearAnalyticsQueue().catch(() => {})
      }
    })
    observesConsent = true
  }
  const consent = await getRheaAnalyticsConsent()
  if (!consent) {
    await runOutboxOperation(async () => {
      if (!(await getRheaAnalyticsConsent())) await removeOutbox()
    })
    return
  }
  if (!CUSTOM_ANALYTICS_CONFIG.cryptoPassword) return
  const loaded = await runOutboxOperation(() => loadOutbox(consent))
  if (loaded.entries.length > 0) scheduleFlush(0)
}

/** Call from the background chrome.alarms listener for ANALYTICS_OUTBOX_ALARM. */
export async function handleAnalyticsOutboxAlarm(alarmName: string): Promise<boolean> {
  if (alarmName !== ANALYTICS_OUTBOX_ALARM) return false
  await flushAnalyticsOutbox()
  return true
}

/** Attempts one persisted batch; only a valid collector code 0 acknowledges it. */
export async function flushAnalyticsOutbox(): Promise<void> {
  if (isFlushing || !CUSTOM_ANALYTICS_CONFIG.cryptoPassword) return
  isFlushing = true
  let consent: string | null = null
  const abortController = new AbortController()
  activeAbortController = abortController
  try {
    consent = await getRheaAnalyticsConsent()
    if (!consent) return
    const batchConsent = consent
    const batch = await runOutboxOperation(async () =>
      (await loadOutbox(batchConsent)).entries.slice(0, MAX_BATCH_SIZE)
    )
    if (batch.length === 0) {
      if (!abortController.signal.aborted) cancelScheduledFlush()
      return
    }

    let acknowledged = false
    try {
      const encryptedData = await encryptAnalyticsPayload(
        JSON.stringify(batch.map(entry => entry.payload)),
        CUSTOM_ANALYTICS_CONFIG.cryptoPassword
      )
      if ((await getRheaAnalyticsConsent()) !== consent || abortController.signal.aborted) return
      const body = await fetchJsonWithTimeout(CUSTOM_ANALYTICS_CONFIG.endpoint, {
        ...jsonRequestInit({ method: 'POST' }, { data: encryptedData }),
        signal: abortController.signal,
        timeoutMs: FETCH_TIMEOUT_MS
      })
      acknowledged = Boolean(
        body && typeof body === 'object' && (body as { code?: unknown }).code === 0
      )
    } catch {
      if (abortController.signal.aborted) return
    }

    await runOutboxOperation(async () => {
      const current = await loadOutbox(batchConsent)
      if ((await getRheaAnalyticsConsent()) !== batchConsent || abortController.signal.aborted)
        return
      const next = settleAnalyticsOutboxBatch(
        current,
        batch.map(entry => entry.id),
        acknowledged,
        Date.now()
      )
      await saveOutbox(batchConsent, next)
      if (abortController.signal.aborted) return
      if (acknowledged) {
        rememberDeliveredKeys(
          batch.flatMap(entry => (entry.idempotencyKey ? [entry.idempotencyKey] : []))
        )
      }
      if (next.entries.length > 0) scheduleFlush(acknowledged ? FLUSH_DELAY_MS : RETRY_DELAY_MS)
      else cancelScheduledFlush()
    })
  } catch {
    if (consent && !abortController.signal.aborted) scheduleFlush(RETRY_DELAY_MS)
  } finally {
    if (activeAbortController === abortController) activeAbortController = null
    isFlushing = false
  }
}

async function removeOutbox(): Promise<void> {
  state = null
  await chrome.storage.local.remove(STORAGE_KEY)
}

/** Drops pending events and aborts an active upload. */
export async function clearAnalyticsQueue(): Promise<void> {
  cancelScheduledFlush()
  activeAbortController?.abort()
  activeAbortController = null
  recentDeliveredKeys.clear()
  await runOutboxOperation(removeOutbox)
}
