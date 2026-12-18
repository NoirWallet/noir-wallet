import { InFlightRequests, SerialTaskQueue } from '@/lib/async-utils'
import type { Network } from '@/types'
import type { DetectedEvmTokenCandidate } from './evm-token-discovery-client'

const DISCOVERY_INTERVAL_MS = 24 * 60 * 60_000
const MANUAL_INTERVAL_MS = 5 * 60_000
const FAILURE_RETRY_INTERVAL_MS = 3 * 60_000
const MAX_TIMING_ENTRIES = 256

interface DiscoveryTiming {
  readonly attemptedAt: number
  readonly failed: boolean
}

type DiscoveryCandidates = readonly DetectedEvmTokenCandidate[]
type DiscoveryResult = DiscoveryCandidates | undefined
type TimingStorage = Pick<chrome.storage.LocalStorageArea, 'get' | 'set'>
type ActivityRetry = { retryAt: number; failures: number }

export function receiptKey(assetId: string, owner: string): string {
  return `${assetId.toLowerCase()}/${owner.toLowerCase()}`
}

export function getTokenDiscoveryTimingStorageKey(network: Network): string {
  return `evm_token_discovery_timing_${network}_v1`
}

export class EvmTokenDiscoverySchedule {
  private readonly storageKey: string
  private readonly retryKey: string
  private readonly retries = new Map<string, ActivityRetry>()
  private retryLoad?: Promise<void>
  private readonly timing = new Map<string, DiscoveryTiming>()
  private readonly queue = new SerialTaskQueue()
  private readonly inFlight = new InFlightRequests<DiscoveryResult>()

  constructor(
    network: Network,
    private readonly storage: TimingStorage | undefined = globalThis.chrome?.storage?.local,
    private readonly now: () => number = Date.now,
    private readonly session: TimingStorage | undefined = globalThis.chrome?.storage?.session
  ) {
    this.storageKey = getTokenDiscoveryTimingStorageKey(network)
    this.retryKey = `evm_receipt_retries_${network}_v1`
  }

  loadActivityRetries(): Promise<void> {
    return (this.retryLoad ??= this.loadRetries())
  }

  isReceiptDue(key: string, previouslySeen: boolean, now: number): boolean {
    const retry = this.retries.get(key)
    return retry ? retry.retryAt <= now : !previouslySeen
  }

  private async loadRetries(): Promise<void> {
    const stored = await this.session?.get(this.retryKey).catch(() => undefined)
    const entries: unknown = stored?.[this.retryKey]
    if (!Array.isArray(entries)) return
    for (const entry of entries.slice(-MAX_TIMING_ENTRIES)) {
      if (!Array.isArray(entry)) continue
      const [key, retryAt, failures] = entry
      if (
        typeof key === 'string' &&
        Number.isSafeInteger(retryAt) &&
        (failures === 1 || failures === 2)
      ) {
        this.retries.set(key, { retryAt, failures })
      }
    }
  }

  async updateActivityRetries(
    recipients: ReadonlyMap<string, ReadonlySet<string>>,
    failed: ReadonlySet<string>,
    now: number
  ): Promise<void> {
    let changed = false
    for (const [assetId, owners] of recipients) {
      for (const owner of owners) {
        const key = receiptKey(assetId, owner)
        const previous = this.retries.get(key)
        if (!previous && !failed.has(assetId)) continue
        changed = true
        this.retries.delete(key)
        const failures = (previous?.failures ?? 0) + 1
        if (failed.has(assetId) && failures <= 2) {
          this.retries.set(key, { retryAt: now + failures * FAILURE_RETRY_INTERVAL_MS, failures })
        }
      }
    }
    if (!changed) return
    while (this.retries.size > MAX_TIMING_ENTRIES) {
      const oldest = this.retries.keys().next()
      if (oldest.done) break
      this.retries.delete(oldest.value)
    }
    await this.queue.run(async () => {
      const entries = Array.from(this.retries, ([key, value]) => [
        key,
        value.retryAt,
        value.failures
      ])
      await this.session?.set({ [this.retryKey]: entries }).catch(() => {})
    })
  }

  async run(
    address: string,
    chainIds: readonly string[],
    now: number,
    force: boolean,
    discover: (address: string, chainIds: readonly string[]) => Promise<DiscoveryCandidates>
  ): Promise<DiscoveryCandidates> {
    const canonicalAddress = address.toLowerCase()
    const canonicalChains = [...new Set(chainIds)].sort()
    const targetKey = JSON.stringify([canonicalAddress, canonicalChains])
    const result = await (this.inFlight.get(targetKey) ??
      this.inFlight.start([targetKey], async () => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(targetKey))
        const key = Array.from(new Uint8Array(digest), byte =>
          byte.toString(16).padStart(2, '0')
        ).join('')
        const attempt = await this.queue.run(async () => {
          await this.load()
          const previous = this.timing.get(key)
          const current = previous && previous.attemptedAt <= now ? previous : undefined
          if (current) {
            const interval = force
              ? MANUAL_INTERVAL_MS
              : current.failed
                ? FAILURE_RETRY_INTERVAL_MS
                : DISCOVERY_INTERVAL_MS
            if (now - current.attemptedAt < interval) return undefined
          }
          const timing = { attemptedAt: now, failed: current?.failed ?? false }
          await this.save(key, timing)
          return timing
        })
        if (!attempt) return force ? [] : undefined

        let candidates: DiscoveryCandidates = []
        let failed = false
        try {
          candidates = await discover(canonicalAddress, canonicalChains)
        } catch {
          failed = true
        }
        if (failed || attempt.failed) {
          const attemptedAt = failed ? Math.max(now, this.now()) : now
          await this.queue.run(async () => {
            await this.load()
            if (this.timing.get(key)?.attemptedAt === now)
              await this.save(key, { attemptedAt, failed })
          })
        }
        return candidates
      }))
    return result ?? (force ? this.run(canonicalAddress, canonicalChains, now, true, discover) : [])
  }

  private async load(): Promise<void> {
    const stored = await this.storage?.get(this.storageKey).catch(() => undefined)
    if (!stored) return
    this.timing.clear()
    const snapshot: unknown = stored[this.storageKey]
    if (!Array.isArray(snapshot)) return
    for (const entry of snapshot.slice(-MAX_TIMING_ENTRIES)) {
      if (!Array.isArray(entry) || entry.length !== 3) continue
      const [key, attemptedAt, failures] = entry
      if (
        typeof key === 'string' &&
        /^[0-9a-f]{64}$/.test(key) &&
        Number.isSafeInteger(attemptedAt) &&
        attemptedAt >= 0 &&
        Number.isSafeInteger(failures) &&
        failures >= 0
      ) {
        this.timing.set(key, { attemptedAt, failed: failures > 0 })
      }
    }
  }

  private async save(key: string, timing: DiscoveryTiming): Promise<void> {
    this.timing.delete(key)
    this.timing.set(key, timing)
    if (this.timing.size > MAX_TIMING_ENTRIES) {
      const oldest = this.timing.keys().next()
      if (!oldest.done) this.timing.delete(oldest.value)
    }
    await this.storage
      ?.set({
        [this.storageKey]: Array.from(this.timing, ([key, timing]) => [
          key,
          timing.attemptedAt,
          Number(timing.failed)
        ])
      })
      .catch(() => {})
  }
}
