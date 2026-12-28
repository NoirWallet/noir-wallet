import type {
  GasStationFundingActivityIntent,
  GasStationFundingContinuation,
  GasStationFundingTask
} from '@/core/gas-station/funding-task'
import { nearGasStationReviewDraft } from '@/services/gas-station/review'
import { runWalletConfirm } from '@/services/hardware/wallet-signing'
import type {
  ConfidentialFundingPlan,
  ConfidentialFundingReview
} from '@/services/shield/funding/model'
import {
  confidentialFundingClient,
  type ClusterNetworkFee,
  type PrepareConfidentialFundingRequest
} from '@/services/shield/funding/client'
import {
  canOpenShieldActivity,
  hasShieldTransferStarted,
  isUnsignedShieldTerminal,
  matchesExternalShieldWithdrawReview
} from '@/services/shield/transfer'

export function buildConfidentialGasStationDraft(input: {
  intentKey: string
  network: PrepareConfidentialFundingRequest['network']
  walletId: string | undefined
  accountId: string | undefined
  chainId: string | undefined
  sourceAddress: string
  nativeBalance: string
  nativePrincipal: string
  fee: Pick<ClusterNetworkFee, 'raw' | 'storageReserveRaw' | 'attachedDepositsRaw' | 'l1FeeWei'>
}) {
  const {
    intentKey,
    network,
    walletId,
    accountId,
    chainId,
    sourceAddress,
    nativeBalance,
    nativePrincipal,
    fee
  } = input
  const draft = {
    intentKey,
    sourceAddress,
    nativeBalance,
    nativePrincipal,
    maximumNetworkFee: fee.raw,
    scope: JSON.stringify([network, walletId, accountId, chainId, sourceAddress]),
    chainId: chainId ?? '',
    feeKey: `${intentKey}:${fee.raw}`
  }
  return draft.chainId.startsWith('near:')
    ? nearGasStationReviewDraft({
        ...draft,
        storageReserve: fee.storageReserveRaw,
        attachedDeposits: fee.attachedDepositsRaw
      })
    : { ...draft, l1FeeWei: fee.l1FeeWei }
}

export function buildConfidentialGasStationSubmission(input: {
  draft: ReturnType<typeof buildConfidentialGasStationDraft>
  request: PrepareConfidentialFundingRequest
  expiresAt: number
  activity: Omit<GasStationFundingActivityIntent, 'kind' | 'senderAddress' | 'feeLimitRaw'>
}) {
  const { draft, request, expiresAt, activity } = input
  return {
    feeKey: draft.feeKey,
    draft,
    expiresAt,
    continuation: {
      kind: 'confidential',
      request,
      planId: crypto.randomUUID()
    } satisfies GasStationFundingContinuation,
    activity: {
      ...activity,
      kind:
        request.operation === 'deposit'
          ? 'shield'
          : request.operation === 'swap'
            ? 'swap'
            : 'withdraw',
      senderAddress: draft.sourceAddress,
      feeLimitRaw: draft.maximumNetworkFee
    } satisfies GasStationFundingActivityIntent
  }
}

export function acceptConfidentialFundingReview(
  review: ConfidentialFundingReview,
  isCurrent: boolean,
  validate?: (review: ConfidentialFundingReview) => string | undefined
) {
  if (!isCurrent) {
    if (review.phase === 'prepared')
      void confidentialFundingClient.cancel(review.planId).catch(() => {})
    return
  }
  if (review.phase === 'prepared') {
    const failure = validate?.(review)
    if (failure !== undefined) {
      void confidentialFundingClient.cancel(review.planId).catch(() => {})
      throw new Error(failure)
    }
  }
  return review
}

export function matchesConfidentialSendReview(
  review: ConfidentialFundingReview,
  request: PrepareConfidentialFundingRequest,
  decimals: { source: number; destination: number }
) {
  return (
    matchesExternalShieldWithdrawReview(review, request, decimals) &&
    review.purpose === request.purpose
  )
}

export function classifyConfidentialFundingPlan(plan: ConfidentialFundingPlan) {
  if (canOpenShieldActivity(plan)) return 'started'
  if (isUnsignedShieldTerminal(plan)) return 'failed'
  return plan.phase === 'prepared' ? 'prepared' : 'pending'
}

type OpenActivity = (plan: ConfidentialFundingPlan) => void
type InspectPlan = (
  planId: string
) => Promise<ReturnType<typeof classifyConfidentialFundingPlan> | 'changed' | null>

async function routeFundingSubmission(
  plan: ConfidentialFundingPlan,
  openActivity: OpenActivity,
  inspect: InspectPlan,
  openOnNeedsAuth: boolean
) {
  if (openOnNeedsAuth ? canOpenShieldActivity(plan) : hasShieldTransferStarted(plan))
    openActivity(plan)
  else await inspect(plan.planId)
}

export async function continueGasFundedConfidentialReview(
  task: GasStationFundingTask | undefined,
  openActivity: OpenActivity,
  inspect: InspectPlan
) {
  if (task?.result?.kind !== 'confidential') return
  const plan = await confidentialFundingClient.get(task.result.planId)
  await routeFundingSubmission(plan, openActivity, inspect, true)
}

export async function confirmConfidentialFundingReview(input: {
  review: Pick<ConfidentialFundingReview, 'planId' | 'payloadFingerprint'>
  checkOnly: boolean
  hosted: boolean
  openOnNeedsAuth: boolean
  openActivity: OpenActivity
  inspect: InspectPlan
  canRecover?: () => boolean
}) {
  const { review, checkOnly, hosted, openOnNeedsAuth, openActivity, inspect, canRecover } = input
  try {
    if (checkOnly) return { kind: 'checked', status: await inspect(review.planId) } as const
    const plan = await runWalletConfirm(hosted, () =>
      confidentialFundingClient.confirm(review.planId, review.payloadFingerprint)
    )
    await routeFundingSubmission(plan, openActivity, inspect, openOnNeedsAuth)
  } catch (cause) {
    if (canRecover && !canRecover()) return
    try {
      return { kind: 'recovered', status: await inspect(review.planId), cause } as const
    } catch {
      return { kind: 'check-failed' } as const
    }
  }
}
