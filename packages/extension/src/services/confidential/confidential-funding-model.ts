export {
  CONFIDENTIAL_WITHDRAW_MIN_COUNT,
  CONFIDENTIAL_WITHDRAW_DEFAULT_COUNT,
  splitConfidentialFundingAmount
} from '@/core/transactions/confidential-funding-binding'
import type {
  ConfidentialSignedPayload,
  ConfidentialWithdrawRequest,
  ConfidentialQuotePayload
} from '@/core/transactions/confidential-funding-binding'
export {
  type ConfidentialErc191SignedPayload,
  type ConfidentialNep413SignedPayload,
  type ConfidentialSignedPayload,
  type ConfidentialSwapType,
  type ConfidentialSendSwapType,
  type ConfidentialQuoteBinding,
  scaleConfidentialBaseAmount,
  type ConfidentialWithdrawRequest,
  normalizeConfidentialWithdrawRequest,
  assertConfidentialQuoteBinding,
  assertFlexibleExternalDepositQuoteBinding,
  assertConfidentialIntentBinding,
  assertDirectConfidentialWithdrawIntentBinding,
  fingerprintConfidentialValue,
  fingerprintDirectConfidentialApproval
} from '@/core/transactions/confidential-funding-binding'

import type { Network } from '@/types'
import type { OneClickOrder } from '@/core/transactions/one-click-order'

export const CONFIDENTIAL_SESSION_REQUIRED_ERROR = 'Shield authorization is required.'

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

export interface ConfidentialQuote extends ConfidentialQuotePayload {
  readonly correlationId: string
  readonly oneClickOrder?: OneClickOrder
}

export function confidentialQuoteAppFeeBps(
  quote: Pick<ConfidentialQuote, 'quoteRequest'> | undefined
): number {
  const fees = quote?.quoteRequest?.appFees
  if (!Array.isArray(fees)) return 0
  let total = 0
  for (const entry of fees) {
    const fee: unknown = entry?.fee
    if (typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0) return 0
    total += fee
    if (total > 10_000) return 0
  }
  return total
}

export interface ConfidentialWithdrawRow {
  readonly sequence: number
  readonly sourceAmountRaw: string
  readonly amountRaw: string
  readonly settledOutputRaw?: string
  readonly depositAddress: string
  readonly oneClickOrder?: OneClickOrder
  readonly destinationAddress: string
  readonly destinationChain: string
  readonly token: string
  readonly deadline: number
  readonly status: string
  readonly intentHash?: string
  readonly errorStatus?: string
  readonly transactionHash?: string
  readonly scheduledAt?: number
  readonly signedPayload?: ConfidentialSignedPayload
}

export type ConfidentialFundingOperation =
  | 'deposit'
  | 'withdraw'
  | 'cluster'
  | 'swap'
  | 'confidential-transfer'

export const CONFIDENTIAL_FUNDING_PURPOSES = [
  'move',
  'native-zec-swap',
  'same-asset-zec-swap'
] as const
export type ConfidentialFundingPurpose = (typeof CONFIDENTIAL_FUNDING_PURPOSES)[number]

export interface ConfidentialFundingPlan {
  readonly schemaVersion: 1
  readonly purpose?: ConfidentialFundingPurpose
  readonly operation?: ConfidentialFundingOperation
  readonly sourceDomain?: 'public' | 'private' | 'shield'
  readonly destinationDomain?: 'public' | 'private' | 'shield'
  readonly planId: string
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly transactionId: string
  readonly phase: ConfidentialFundingPhase
  readonly resumePhase?: Exclude<ConfidentialFundingPhase, 'needs-auth'>
  readonly source: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
    amountRaw: string
    address: string
  }>
  readonly destination: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
    address: string
  }>
  readonly signerId: string
  readonly externalRecipient?: string
  readonly addressIndex: number
  readonly slippageBps: number
  readonly requiresDeposit: boolean
  readonly confidentialBaselineRaw: string
  readonly depositQuote?: ConfidentialQuote
  readonly swapQuote?: ConfidentialQuote
  readonly quoteTimeEstimateSeconds?: number
  readonly reviewedAppFeesFingerprint?: string
  readonly reviewedAppFeeBps?: number
  readonly preparedDeposit?: Readonly<{
    commandId: string
    payloadFingerprint: string
    expiresAt: number
    preparedTransfer: unknown
    rawTransaction?: string
    transactionHash?: string
  }>
  readonly approvalFingerprint: string
  readonly approvalExpiresAt: number
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly settledOutputRaw?: string
  readonly splitSourceAmounts: readonly string[]
  readonly withdraws: readonly ConfidentialWithdrawRow[]
  readonly frozenRequest?: ConfidentialWithdrawRequest
  readonly requestFingerprint?: string
  readonly orderId?: string
  readonly batchSubmissionAttemptedAt?: number
  readonly settlementCheckedAt?: number
  readonly backendStatus?: string
  readonly errorStatus?: string
  readonly dedupKey?: string
  readonly dappSiteFingerprint?: string
  readonly createdAt: number
  readonly updatedAt: number
}

export function needsConfidentialSubmissionCheck(
  plan: Pick<ConfidentialFundingPlan, 'operation' | 'phase' | 'errorStatus'>
): boolean {
  return (
    plan.operation === 'withdraw' &&
    plan.phase === 'submitting' &&
    /^SERVICE_4\d\d$/.test(plan.errorStatus ?? '')
  )
}

export function canRetryConfidentialSubmission(
  plan: Pick<ConfidentialFundingPlan, 'operation' | 'phase' | 'errorStatus' | 'withdraws'>,
  now = Date.now()
): boolean {
  return (
    needsConfidentialSubmissionCheck(plan) &&
    plan.withdraws.some(row => row.status.trim().toUpperCase() === 'SIGNED' && row.deadline > now)
  )
}

export interface ConfidentialFundingReview {
  readonly planId: string
  readonly purpose?: ConfidentialFundingPurpose
  readonly operation?: ConfidentialFundingOperation
  readonly sourceDomain?: 'public' | 'private' | 'shield'
  readonly destinationDomain?: 'public' | 'private' | 'shield'
  readonly network?: Network
  readonly keyDomainId?: string
  readonly accountId?: string
  readonly transactionId: string
  readonly phase: ConfidentialFundingPhase
  readonly payloadFingerprint: string
  readonly expiresAt: number
  readonly requiresDeposit: boolean
  readonly depositAddress?: string
  readonly sourceAmountRaw: string
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly sourceAddress: string
  readonly destinationAddress: string
  readonly externalRecipient?: string
  readonly withdrawCount: number
  readonly quoteWithdrawFeeRaw?: string
  readonly quoteRefundFeeRaw?: string
  readonly quoteTimeEstimateSeconds?: number
  readonly quoteAppFeeBps?: number
  readonly slippageBps?: number
  readonly sourceNetworkFee?: Readonly<{
    raw: string
    symbol: string
    decimals: number
    storageReserveRaw?: string
    attachedDepositsRaw?: string
  }>
  readonly sourceEvmFee?: Readonly<{
    transactionType: 'eip1559' | 'legacy'
    gasLimit: string
    maxFeePerGasWei?: string
    maxPriorityFeePerGasWei?: string
    gasPriceWei?: string
  }>
}

export interface ConfidentialFundingPreview {
  readonly amountOutRaw: string
  /** Origin-asset amount required to fund the quote. Present for direct send and swap previews. */
  readonly amountInRaw?: string
  readonly minimumOutputRaw: string
  readonly expiresAt: number
  readonly appFeeBps?: number
  readonly timeEstimateSeconds?: number
  /** Origin-chain deposit address from the same live quote used for this preview. */
  readonly depositAddress?: string
}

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

export type ConfidentialBatchSettlement =
  | 'confirming'
  | 'success'
  | 'partial'
  | 'refunded'
  | 'failed'
  | 'expired'
  | 'cancelled'

function normalizeChildStatus(value: unknown): ConfidentialChildSettlement {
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

export function mergeConfidentialWithdrawObservation(
  row: ConfidentialWithdrawRow,
  observation: Readonly<{
    status: string
    transactionHash?: string
    errorStatus?: string
    settledOutputRaw?: string
  }> | null
): ConfidentialWithdrawRow {
  if (!observation) return row
  const current = normalizeChildStatus(row.status)
  const observed = normalizeChildStatus(observation.status)
  if (current !== 'pending') {
    // A failed withdrawal can still settle as refunded; other terminal changes are stale.
    if (
      observed !== current &&
      !(observed === 'refunded' && ['failed', 'expired', 'cancelled'].includes(current))
    ) {
      return row
    }
    return Object.freeze({
      ...row,
      ...(observed !== current ? { status: observation.status } : {}),
      ...(!row.transactionHash && observation.transactionHash && observed !== 'refunded'
        ? { transactionHash: observation.transactionHash }
        : {}),
      ...(!row.errorStatus && observation.errorStatus
        ? { errorStatus: observation.errorStatus }
        : {}),
      ...(!row.settledOutputRaw && observation.settledOutputRaw && observed === 'success'
        ? { settledOutputRaw: observation.settledOutputRaw }
        : {})
    })
  }
  return Object.freeze({
    ...row,
    status: observation.status,
    ...(observation.transactionHash && observed !== 'refunded'
      ? { transactionHash: observation.transactionHash }
      : {}),
    ...(observation.errorStatus ? { errorStatus: observation.errorStatus } : {}),
    ...(observation.settledOutputRaw && observed === 'success'
      ? { settledOutputRaw: observation.settledOutputRaw }
      : {})
  })
}

export function aggregateConfidentialSettlement(
  statuses: readonly unknown[]
): ConfidentialBatchSettlement {
  if (statuses.length === 0) {
    throw new Error('A confidential settlement requires a child status')
  }
  const normalized = statuses.map(normalizeChildStatus)
  const successes = normalized.filter(status => status === 'success').length
  if (successes === normalized.length) return 'success'
  const terminal = normalized.every(status => status !== 'pending')
  if (successes > 0 && terminal) return 'partial'
  if (!terminal) return 'confirming'
  if (normalized.every(status => status === 'refunded')) return 'refunded'
  if (normalized.some(status => status === 'failed')) return 'failed'
  if (normalized.some(status => status === 'expired')) return 'expired'
  return 'cancelled'
}

export function getConfidentialFundingProgress(
  plan: Pick<ConfidentialFundingPlan, 'phase' | 'withdraws'>
): ConfidentialFundingProgress {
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

// EVM hex addresses compare without case; every other encoding here (Solana base58, Zcash) is
// case-sensitive, so a differently cased echo names a different account.
