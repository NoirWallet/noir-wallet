export type ConfidentialFundingPhase =
  | 'prepared'
  | 'authorized'
  | 'deposit-signed'
  | 'deposit-confirming'
  | 'signing-withdraws'
  | 'submitting'
  | 'processing'
  | 'partial'
  | 'ready'
  | 'refunded'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'needs-auth'

export interface ConfidentialFundingProgress {
  readonly stage: 'preparing' | 'adding' | 'processing' | 'ready' | 'failed'
  readonly completed: number
  readonly total: number
  readonly message: string
}

export type ConfidentialChildSettlement =
  | 'pending'
  | 'success'
  | 'refunded'
  | 'failed'
  | 'expired'
  | 'cancelled'

export function normalizeChildStatus(value: unknown): ConfidentialChildSettlement {
  const status = String(value ?? '')
    .trim()
    .toUpperCase()
  if (status === 'SUCCESS' || status === 'COMPLETED') return 'success'
  if (status === 'REFUNDED') return 'refunded'
  if (status === 'FAILED') return 'failed'
  if (status === 'EXPIRED') return 'expired'
  if (status === 'CANCELLED') return 'cancelled'
  return 'pending'
}

export function confidentialFailurePhase(status: string) {
  const settlement = normalizeChildStatus(status)
  return settlement === 'pending' || settlement === 'success' ? null : settlement
}

export function phaseForSettlement(
  settlement: Exclude<ConfidentialChildSettlement, 'pending'> | 'confirming' | 'partial'
): ConfidentialFundingPhase {
  if (settlement === 'success') return 'ready'
  if (settlement === 'confirming') return 'processing'
  return settlement
}

export function getConfidentialFundingProgress(plan: {
  readonly phase: ConfidentialFundingPhase
  readonly withdraws: readonly { readonly status: string }[]
}): ConfidentialFundingProgress {
  const total = plan.withdraws.length
  const completed = plan.withdraws.filter(row => {
    const status = normalizeChildStatus(row.status)
    return status !== 'pending'
  }).length
  if (plan.phase === 'needs-auth') {
    return Object.freeze({
      stage: 'preparing',
      completed,
      total,
      message: 'Authorization required'
    })
  }
  if (plan.phase === 'ready') {
    return Object.freeze({ stage: 'ready', completed: total, total, message: 'Ready' })
  }
  if (['partial', 'refunded', 'failed', 'expired', 'cancelled'].includes(plan.phase)) {
    return Object.freeze({
      stage: 'failed',
      completed,
      total,
      message: plan.phase === 'partial' ? 'Partially completed' : 'Confidential funding failed'
    })
  }
  if (plan.phase === 'processing') {
    return Object.freeze({
      stage: 'processing',
      completed,
      total,
      message: `Processing ${completed} of ${total}`
    })
  }
  if (
    plan.phase === 'deposit-signed' ||
    plan.phase === 'deposit-confirming' ||
    plan.phase === 'signing-withdraws' ||
    plan.phase === 'submitting'
  ) {
    return Object.freeze({ stage: 'adding', completed, total, message: 'Adding privately' })
  }
  return Object.freeze({ stage: 'preparing', completed, total, message: 'Preparing' })
}
