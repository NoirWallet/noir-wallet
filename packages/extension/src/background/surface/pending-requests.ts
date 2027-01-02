import type { Network, Nu8PaymentReview } from '@/types'

export interface PendingRequest {
  id: string
  origin: string
  action: string
  data: any
  walletId: string
  accountId: string
  network: Network
  authorizationRevision: number
  paymentReview?: Nu8PaymentReview
  timestamp: number
}

interface PendingRequestEntry {
  readonly request: PendingRequest
  expiryTimer: ReturnType<typeof setTimeout>
  cancelListener?: () => void
}

const EVM_GAS_FUNDING_APPROVAL_TIMEOUT_MS = 30 * 60 * 1000
// The user chooses a password for the key file and types the wallet password.
const TASK_KEY_EXPORT_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000

/** How long an approval window stays open before it closes as declined. */
export const APPROVAL_WINDOW_TIMEOUT_MS = 2 * 60 * 1000

/** Gas Station reviews stay open long enough to deposit and settle a gas request. */
export const EXTENDED_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000

/** How long a window that takes the user some time stays open; undefined for others. */
export function longApprovalTimeoutMs(action: string, data?: unknown): number | undefined {
  if (action === 'evmGasFunding') return EVM_GAS_FUNDING_APPROVAL_TIMEOUT_MS
  if (action === 'taskKeyExport') return TASK_KEY_EXPORT_APPROVAL_TIMEOUT_MS
  if (data === null || typeof data !== 'object') return undefined
  const review = data as { stationPaysGas?: unknown; batchDeadlineAt?: unknown }
  if (review.stationPaysGas !== true) return undefined
  if (action === 'evmTransaction') return EXTENDED_APPROVAL_TIMEOUT_MS
  // A Station NEAR batch shares one clock: later windows never restart it.
  if (action === 'nearTransaction') {
    const remaining =
      typeof review.batchDeadlineAt === 'number' && Number.isSafeInteger(review.batchDeadlineAt)
        ? review.batchDeadlineAt - Date.now()
        : EXTENDED_APPROVAL_TIMEOUT_MS
    return Math.max(0, Math.min(EXTENDED_APPROVAL_TIMEOUT_MS, remaining))
  }
  return undefined
}

export class PendingRequestsManager {
  private requests = new Map<string, PendingRequestEntry>()

  get isPending(): boolean {
    return this.requests.size > 0
  }

  /**
   * Create a pending request and return its ID.
   * Captures walletId/accountId at creation time so the correct wallet
   * is used even if the user switches accounts before approval.
   */
  create(
    origin: string,
    action: string,
    data: any,
    walletId: string,
    accountId: string,
    network: Network,
    authorizationRevision: number
  ): string {
    const id = crypto.randomUUID()

    const request = {
      id,
      origin,
      action,
      data,
      walletId,
      accountId,
      network,
      authorizationRevision,
      timestamp: Date.now()
    }

    const expiryTimer = setTimeout(
      () => this.cancel(id),
      longApprovalTimeoutMs(action, data) ?? 5 * 60 * 1000
    )
    this.requests.set(id, { request, expiryTimer })

    return id
  }

  /**
   * Re-arm a pending request's expiry to a fixed deadline counted from its creation,
   * so repeated extension requests never accumulate. A NEAR Station batch caps the
   * deadline at the batch clock carried on the request data.
   */
  extend(id: string, timeoutMs: number = EXTENDED_APPROVAL_TIMEOUT_MS): number | null {
    const entry = this.requests.get(id)
    if (!entry) return null
    const batchDeadlineAt = entry.request.data?.batchDeadlineAt
    const deadline = Math.min(
      entry.request.timestamp + timeoutMs,
      ...(typeof batchDeadlineAt === 'number' && Number.isSafeInteger(batchDeadlineAt)
        ? [batchDeadlineAt]
        : [])
    )
    const delay = deadline - Date.now()
    if (delay <= 0) return null
    clearTimeout(entry.expiryTimer)
    entry.expiryTimer = setTimeout(() => this.cancel(id), delay)
    return deadline
  }

  /**
   * Get a pending request without removing it
   */
  get(id: string): PendingRequest | null {
    return this.requests.get(id)?.request ?? null
  }

  updateData(id: string, data: unknown): boolean {
    const entry = this.requests.get(id)
    if (!entry) return false
    entry.request.data = data
    return true
  }

  /**
   * Get and remove a pending request
   */
  consume(id: string): PendingRequest | null {
    const entry = this.take(id)
    return entry?.request ?? null
  }

  complete(id: string): void {
    this.take(id)
  }

  onCancel(id: string, listener: () => void): () => void {
    const entry = this.requests.get(id)
    if (!entry) {
      listener()
      return () => {}
    }
    entry.cancelListener = listener
    return () => {
      const current = this.requests.get(id)
      if (current?.cancelListener === listener) current.cancelListener = undefined
    }
  }

  /**
   * Cancel a pending request
   */
  cancel(id: string): void {
    const entry = this.take(id)
    entry?.cancelListener?.()
  }

  cancelExceptContext(walletId: string, accountId: string): number {
    let cancelled = 0
    for (const entry of [...this.requests.values()]) {
      if (entry.request.walletId === walletId && entry.request.accountId === accountId) continue
      this.cancel(entry.request.id)
      cancelled += 1
    }
    return cancelled
  }

  cancelContext(walletId: string, accountId?: string): number {
    let cancelled = 0
    for (const entry of [...this.requests.values()]) {
      if (
        entry.request.walletId === walletId &&
        (accountId === undefined || entry.request.accountId === accountId)
      ) {
        this.cancel(entry.request.id)
        cancelled += 1
      }
    }
    return cancelled
  }

  countContext(
    walletId: string,
    accountId: string,
    matchesAction: (action: string) => boolean = () => true
  ): number {
    let count = 0
    for (const entry of this.requests.values()) {
      if (
        entry.request.walletId === walletId &&
        entry.request.accountId === accountId &&
        matchesAction(entry.request.action)
      ) {
        count += 1
      }
    }
    return count
  }

  cancelContextMatching(
    walletId: string,
    accountId: string,
    matchesAction: (action: string) => boolean
  ): number {
    let cancelled = 0
    for (const entry of [...this.requests.values()]) {
      if (
        entry.request.walletId !== walletId ||
        entry.request.accountId !== accountId ||
        !matchesAction(entry.request.action)
      ) {
        continue
      }
      this.cancel(entry.request.id)
      cancelled += 1
    }
    return cancelled
  }

  cancelOrigin(origin: string, matchesAction: (action: string) => boolean = () => true): number {
    let cancelled = 0
    for (const entry of [...this.requests.values()]) {
      if (entry.request.origin !== origin || !matchesAction(entry.request.action)) continue
      this.cancel(entry.request.id)
      cancelled += 1
    }
    return cancelled
  }

  cancelAll(matchesAction: (action: string) => boolean = () => true): number {
    const ids = [...this.requests.values()]
      .filter(entry => matchesAction(entry.request.action))
      .map(entry => entry.request.id)
    ids.forEach(id => this.cancel(id))
    return ids.length
  }

  private take(id: string): PendingRequestEntry | null {
    const entry = this.requests.get(id)
    if (!entry) return null
    this.requests.delete(id)
    clearTimeout(entry.expiryTimer)
    return entry
  }
}

export const pendingRequestsManager = new PendingRequestsManager()
