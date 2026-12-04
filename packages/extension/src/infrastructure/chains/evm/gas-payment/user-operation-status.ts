import type { DelegationState } from './protocol'
import { EVM_GAS_STATUS_MISS_GRACE_MS } from './timeouts'
import type { SponsoredGasWorker, SponsoredWorkerCall } from './worker-api'

export type SponsoredUserOperationPoll =
  | { readonly kind: 'query-failed' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'pending'; readonly state: 'queued' | 'submitted' | 'included' }
  | { readonly kind: 'rejected' }
  | {
      readonly kind: 'receipt'
      readonly success: boolean
      readonly transactionHash?: string
    }

export type SponsoredMonitorDecision =
  | { readonly action: 'unchanged' }
  | { readonly action: 'accepted' }
  | { readonly action: 'failed'; readonly code: 'dropped' | 'reverted' }
  | { readonly action: 'included'; readonly transactionHash: string }

export async function pollSponsoredUserOperation(
  worker: SponsoredGasWorker,
  input: {
    readonly userOperationHash: string
    readonly call: SponsoredWorkerCall
  }
): Promise<SponsoredUserOperationPoll> {
  try {
    const receipt = await worker.getUserOperationReceipt(input.userOperationHash, {
      ...input.call,
      recordCircuit: false
    })
    if (receipt) {
      return Object.freeze({
        kind: 'receipt',
        success: receipt.success,
        ...(receipt.transactionHash ? { transactionHash: receipt.transactionHash } : {})
      })
    }
    const status = await worker.getUserOperationStatus(input.userOperationHash, {
      ...input.call,
      recordCircuit: false
    })
    if (status.state === 'missing') return Object.freeze({ kind: 'missing' })
    if (status.state === 'rejected') return Object.freeze({ kind: 'rejected' })
    return Object.freeze({ kind: 'pending', state: status.state })
  } catch {
    return Object.freeze({ kind: 'query-failed' })
  }
}

/**
 * UserOperation receipt success wins over the bundle transaction status.
 * A missing status becomes a failure only after validUntil plus the grace period.
 * Query failures leave the current state unchanged.
 */
export function interpretSponsoredUserOperation(input: {
  readonly poll: SponsoredUserOperationPoll
  readonly segmentStatus: 'signed' | 'broadcast' | 'confirming' | 'final' | 'failed'
  readonly validUntil: bigint
  readonly now: number
  readonly delegationState?: DelegationState
}): SponsoredMonitorDecision {
  if (input.segmentStatus === 'final' || input.segmentStatus === 'failed') {
    return Object.freeze({ action: 'unchanged' })
  }
  const poll = input.poll
  if (poll.kind === 'query-failed') return Object.freeze({ action: 'unchanged' })
  if (poll.kind === 'rejected') return Object.freeze({ action: 'failed', code: 'reverted' })
  if (poll.kind === 'receipt') {
    if (!poll.success) return Object.freeze({ action: 'failed', code: 'reverted' })
    if (poll.transactionHash) {
      return Object.freeze({ action: 'included', transactionHash: poll.transactionHash })
    }
    return input.segmentStatus === 'signed'
      ? Object.freeze({ action: 'accepted' })
      : Object.freeze({ action: 'unchanged' })
  }
  if (poll.kind === 'pending') {
    return input.segmentStatus === 'signed'
      ? Object.freeze({ action: 'accepted' })
      : Object.freeze({ action: 'unchanged' })
  }
  const expiry = input.validUntil * 1000n + BigInt(EVM_GAS_STATUS_MISS_GRACE_MS)
  if (BigInt(input.now) > expiry) return Object.freeze({ action: 'failed', code: 'dropped' })
  return Object.freeze({ action: 'unchanged' })
}
