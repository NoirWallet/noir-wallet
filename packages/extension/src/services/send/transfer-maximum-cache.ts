import { DedupPromise } from '@/lib/async-utils'
import type { TransferMaximum } from './transfer-maximum-model'

const MAXIMUM_ESTIMATE_TTL_MS = 30_000

/** Shares only fresh estimates for the currently active transfer context. */
export class TransferMaximumEstimateCache {
  private scope: string | null = null
  private revision = 0
  private value: TransferMaximum | null = null
  private pending = new DedupPromise<TransferMaximum>()

  constructor(private readonly now: () => number = Date.now) {}

  setScope(scope: string | null): void {
    if (this.scope === scope) return
    this.scope = scope
    this.revision += 1
    this.value = null
    this.pending = new DedupPromise<TransferMaximum>()
  }

  read(scope: string): TransferMaximum | null {
    return this.scope === scope && this.value && (this.value.expiresAt ?? 0) > this.now()
      ? this.value
      : null
  }

  update(scope: string, value: TransferMaximum): TransferMaximum {
    if (this.scope !== scope) throw new Error('The maximum estimate context has changed')
    this.revision += 1
    this.pending = new DedupPromise<TransferMaximum>()
    return this.store(value)
  }

  private store(value: TransferMaximum): TransferMaximum {
    const expiresAt = Math.min(value.expiresAt ?? Infinity, this.now() + MAXIMUM_ESTIMATE_TTL_MS)
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now())
      throw new Error('The maximum estimate has expired. Try again.')
    const result = { ...value, expiresAt }
    this.value = result
    return result
  }

  async request(scope: string, estimate: () => Promise<TransferMaximum>): Promise<TransferMaximum> {
    if (this.scope !== scope) throw new Error('The maximum estimate context has changed')
    const cached = this.read(scope)
    if (cached) return cached
    const revision = this.revision
    return this.pending.run(async () => {
      const value = await estimate()
      if (revision !== this.revision || this.scope !== scope) return value
      return this.store(value)
    })
  }
}
