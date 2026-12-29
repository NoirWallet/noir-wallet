import type {
  GasStationFundingActivityIntent,
  GasStationFundingContinuation,
  GasStationFundingTask
} from '@/core/gas-station/funding-task'
import { nearGasStationPreviewFundingAmount } from '@/services/gas-station/requirement'
import { nearGasStationReviewDraft } from '@/services/gas-station/review'
import { runWalletConfirm } from '@/services/hardware/wallet-signing'
import type {
  ConfidentialFundingPreview,
  ConfidentialFundingPlan,
  ConfidentialFundingReview
} from '@/services/shield/funding/model'
import {
  clusterNetworkFeeDetails,
  confidentialFundingClient,
  previewStationShieldMove,
  type ClusterNetworkFee,
  type PrepareConfidentialFundingRequest
} from '@/services/shield/funding/client'
import {
  buildShieldMoveRequest,
  matchesFixedShieldFundsRecipient
} from '@/services/shield/funds-route'
import {
  canOpenShieldActivity,
  hasShieldTransferStarted,
  isUnsignedShieldTerminal,
  matchesExternalShieldWithdrawReview,
  matchesShieldReview,
  type ShieldFundingAsset
} from '@/services/shield/transfer'
import type { QuoteReviewCandidate, QuoteTerms } from '@/services/swap/quote-review'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'

export function previewConfidentialGasFunding(input: {
  source: Pick<ShieldFundingAsset, 'asset' | 'chain'> | null | undefined
  nativeBalance: string | null
  amountRaw: string | null | undefined
  fee:
    | Pick<ClusterNetworkFee, 'raw' | 'storageReserveRaw' | 'attachedDepositsRaw'>
    | null
    | undefined
}) {
  const { source, nativeBalance, amountRaw, fee } = input
  if (source?.chain.chain.family !== 'near' || !fee || nativeBalance === null) return undefined
  return nearGasStationPreviewFundingAmount({
    nativeBalance,
    nativePrincipal: source.asset.asset.kind === 'native' ? (amountRaw ?? '0') : '0',
    maximumNetworkFee: fee.raw,
    storageReserve: fee.storageReserveRaw,
    attachedDeposits: fee.attachedDepositsRaw
  })
}

export function buildConfidentialGasStationDraft(input: {
  intentKey: string
  chainId: string | undefined
  sourceAddress: string
  nativeBalance: string
  nativePrincipal: string
  fee: Pick<ClusterNetworkFee, 'raw' | 'storageReserveRaw' | 'attachedDepositsRaw' | 'l1FeeWei'>
}) {
  const { intentKey, chainId, sourceAddress, nativeBalance, nativePrincipal, fee } = input
  const draft = {
    intentKey,
    sourceAddress,
    nativeBalance,
    nativePrincipal,
    maximumNetworkFee: fee.raw,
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
  swap?: boolean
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
        input.swap || request.operation === 'swap'
          ? 'swap'
          : request.operation === 'deposit'
            ? 'shield'
            : 'withdraw',
      senderAddress: draft.sourceAddress,
      feeLimitRaw: draft.maximumNetworkFee
    } satisfies GasStationFundingActivityIntent
  }
}

export interface ConfidentialSwapPayment {
  readonly request: PrepareConfidentialFundingRequest
  readonly feeRaw: string
  readonly storageReserveRaw: string
  readonly attachedDepositsRaw: string
  readonly l1FeeWei: string | null
  readonly sourceAddress: string
  readonly nativeBalanceRaw: string
  readonly nativeFeeAssetId: string
  readonly nativePrincipal: string
  readonly expiresAt: number
  readonly chainId: string
  readonly family: 'evm' | 'near'
  readonly assetId: string
  readonly recipientChainId: string
}

export function buildConfidentialSwapPayment(payment: ConfidentialSwapPayment) {
  const draft = buildConfidentialGasStationDraft({
    intentKey: JSON.stringify(payment.request),
    sourceAddress: payment.sourceAddress,
    nativeBalance: payment.nativeBalanceRaw,
    nativePrincipal: payment.nativePrincipal,
    chainId: payment.chainId,
    fee: {
      raw: payment.feeRaw,
      storageReserveRaw: payment.storageReserveRaw,
      attachedDepositsRaw: payment.attachedDepositsRaw,
      l1FeeWei: payment.l1FeeWei ?? undefined
    }
  })
  return buildConfidentialGasStationSubmission({
    draft,
    request: payment.request,
    expiresAt: payment.expiresAt,
    swap: true,
    activity: {
      recipientAddress: payment.sourceAddress,
      recipientChainId: payment.recipientChainId,
      assetId: payment.assetId,
      amountRaw: payment.request.source.amountRaw,
      feeAssetId: payment.nativeFeeAssetId
    }
  })
}

export function confidentialQuoteTerms(
  quote: ConfidentialFundingPreview | ConfidentialFundingReview
): QuoteTerms {
  return 'planId' in quote
    ? {
        expected: quote.expectedOutputRaw,
        minimum: quote.minimumOutputRaw,
        appFeeBps: quote.quoteAppFeeBps,
        withdrawFee: quote.quoteWithdrawFeeRaw
      }
    : {
        expected: quote.amountOutRaw,
        minimum: quote.minimumOutputRaw,
        appFeeBps: quote.appFeeBps
      }
}

export function acceptConfidentialFundingReview(
  review: ConfidentialFundingReview,
  isCurrent: boolean,
  validate?: (review: ConfidentialFundingReview) => string | undefined,
  stage?: (candidate: QuoteReviewCandidate) => boolean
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
    if (
      stage &&
      !stage({
        id: JSON.stringify([review.planId, review.payloadFingerprint]),
        terms: confidentialQuoteTerms(review),
        expiresAt: review.expiresAt
      })
    ) {
      void confidentialFundingClient.cancel(review.planId).catch(() => {})
      return
    }
  }
  return review
}

type ShieldMoveRoute = Parameters<typeof buildShieldMoveRequest>[0] & {
  sourceAddress: string
  targetAddress: string
}

export async function prepareShieldMoveReview(
  route: ShieldMoveRoute,
  attempt: {
    dedupKey: string
    isCurrent: () => boolean
    onExpired: () => void
  }
) {
  const request = buildShieldMoveRequest(route, { kind: 'review', dedupKey: attempt.dedupKey })
  const review = await confidentialFundingClient.prepare(request)
  return acceptConfidentialFundingReview(review, attempt.isCurrent(), candidate => {
    if (candidate.expiresAt <= Date.now()) {
      attempt.onExpired()
      return 'Shield review expired. Try again.'
    }
    const ownAddress =
      route.fixedDirection === 'unshield' ? route.targetAddress : route.sourceAddress
    if (
      !matchesShieldReview(candidate, request) ||
      (route.fixedDirection && !matchesFixedShieldFundsRecipient(candidate, request, ownAddress))
    )
      return 'Shield review changed. Try again.'
  })
}

export async function previewGasFundedShieldMove(
  route: ShieldMoveRoute,
  estimates: Parameters<typeof previewStationShieldMove>[1],
  isCurrent: () => boolean
) {
  const request = buildShieldMoveRequest(route, { kind: 'station-preview' })
  const preview = await previewStationShieldMove(request, estimates, isCurrent)
  if (!preview) return null
  const fee = clusterNetworkFeeDetails(preview.sourceNetworkFee)
  const review: ConfidentialFundingReview = {
    planId: 'station-preview',
    transactionId: 'station-preview',
    phase: 'prepared',
    payloadFingerprint: 'station-preview',
    expiresAt: preview.expiresAt,
    requiresDeposit: true,
    sourceAmountRaw: preview.sourceAmountRaw,
    expectedOutputRaw: preview.expectedOutputRaw,
    minimumOutputRaw: preview.minimumOutputRaw,
    sourceAddress: route.sourceAddress,
    destinationAddress: route.to === 'shield' ? '' : route.targetAddress,
    withdrawCount: request.operation === 'cluster' ? 2 : 1,
    ...(request.operation === 'cluster' ? { operation: 'cluster' } : {}),
    sourceNetworkFee: preview.sourceNetworkFee,
    ...(fee
      ? {
          sourceEvmFee: {
            transactionType: fee.transactionType ?? 'eip1559',
            gasLimit: fee.gasLimit,
            ...(fee.maxFeePerGasWei ? { maxFeePerGasWei: fee.maxFeePerGasWei } : {}),
            ...(fee.maxPriorityFeePerGasWei
              ? { maxPriorityFeePerGasWei: fee.maxPriorityFeePerGasWei }
              : {}),
            ...(fee.gasPriceWei ? { gasPriceWei: fee.gasPriceWei } : {})
          }
        }
      : {})
  }
  return {
    request,
    review,
    fee: preview.sourceNetworkFee,
    native: route.asset.asset.kind === 'native'
  }
}

export type GasFundedShieldMove = NonNullable<
  Awaited<ReturnType<typeof previewGasFundedShieldMove>>
> & { key: string }

export function shieldMoveGasDraft(move: GasFundedShieldMove, nativeBalance: string) {
  return buildConfidentialGasStationDraft({
    intentKey: move.key,
    chainId: move.request.source.chainId,
    sourceAddress: move.review.sourceAddress,
    nativeBalance,
    nativePrincipal: move.native ? move.request.source.amountRaw : '0',
    fee: move.fee
  })
}

export function shieldMoveGasSubmission(
  move: GasFundedShieldMove,
  nativeBalance: string,
  feeAssetId: string
) {
  const { request, review } = move
  return buildConfidentialGasStationSubmission({
    draft: shieldMoveGasDraft(move, nativeBalance),
    request,
    expiresAt: review.expiresAt,
    activity: {
      recipientAddress: review.destinationAddress || review.sourceAddress,
      recipientChainId: request.destination.chainId,
      assetId: request.source.assetId,
      amountRaw: request.source.amountRaw,
      feeAssetId
    }
  })
}

export function buildConfidentialSendPending(
  review: ConfidentialFundingReview,
  draft: Readonly<{
    request: PrepareConfidentialFundingRequest
    source: ShieldFundingAsset
    destination: ShieldFundingAsset
    amount: string
    sourcePriceUsd: string | undefined
  }>
) {
  return {
    ...draft,
    review,
    amount:
      draft.request.swapType === 'EXACT_OUTPUT'
        ? formatBaseUnitDecimalAmount(review.sourceAmountRaw, draft.source.asset.metadata.decimals)
        : draft.amount
  }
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
