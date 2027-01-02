import type { EvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/services/swap/rhea'
import type { NetworkFeeTier, RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import {
  estimateRheaEvmReview,
  type PendingRheaEvmAfterApproval,
  type RheaEvmFeeEstimate
} from '@/services/swap/rhea/rhea-review'
import type { WalletOwnedQuoteAsset } from '@/core/chains/contracts/quote-deposit'
import type { ExecutionMode as QuoteDepositExecutionMode } from '@/core/accounts/execution-identity'
import {
  getRheaSwapIssue,
  retrySwapRead,
  rheaSwapClient
} from '@/services/swap/rhea/rhea-swap-client'
import { swapQuoteIssue, type SwapQuoteIssue, isSwapQuoteTimeout } from './swap-quote-error-message'
import type { Translator } from '@/i18n/translator'
import {
  getEvmFeeTierPreviews,
  type NetworkFeePreviews
} from '@/services/send/network-fee-presentation'

export function getSwapFormFailure(
  error: unknown,
  refreshing: boolean,
  t?: Translator
): SwapQuoteIssue | null {
  const issue = getRheaSwapIssue(error, t)
  if (issue.reason === 'unavailable' || issue.reason === 'no-route') {
    if (refreshing) return null
    return swapQuoteIssue('unavailable', t)
  }
  return refreshing && isSwapQuoteTimeout(error) ? null : issue
}

interface SwapReviewRequest {
  readonly quote: RheaSwapQuoteView
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly requestedAmount: string
}

export function assertSwapReviewMatchesRequest(
  review: RheaSwapReviewView,
  input: SwapReviewRequest
): void {
  const amount = input.swapType === 'EXACT_OUTPUT' ? review.estimatedOut : review.amountIn
  if (
    review.quoteHandle !== input.quote.quoteHandle ||
    review.recipient !== input.quote.recipient ||
    amount !== input.requestedAmount
  ) {
    throw new Error('Swap review does not match the requested transfer.')
  }
}

export async function prepareSwapFormReview(
  input: SwapReviewRequest & { readonly isCurrent: () => boolean }
): Promise<RheaSwapReviewView | null> {
  const review = await retrySwapRead(
    () => rheaSwapClient.prepare(input.quote.quoteHandle),
    input.isCurrent
  )
  if (!input.isCurrent()) return null
  assertSwapReviewMatchesRequest(review, input)
  return review
}

export async function estimateCombinedSwapFee(input: {
  readonly source: Extract<WalletOwnedQuoteAsset, { family: 'evm' }>
  readonly review: RheaSwapReviewView
  readonly binding: RheaSwapTransactionBinding
  readonly executionMode: QuoteDepositExecutionMode
  readonly capabilities: EvmExecutionCapabilities
  readonly feeTier: NetworkFeeTier
  readonly customFee: Readonly<{ approval: boolean; selection: EvmFeeSelection }> | null
  readonly isCurrent: () => boolean
}): Promise<RheaEvmFeeEstimate | null> {
  const execution = input.review.execution.kind
  if (execution !== 'evm-transaction' && execution !== 'evm-signature') {
    return null
  }
  const estimated = await estimateRheaEvmReview({
    source: input.source,
    execution,
    binding: input.binding,
    executionMode: input.executionMode,
    capabilities: input.capabilities,
    allowCombinedApproval: true,
    feeTier: input.feeTier,
    feeEdit: undefined,
    customFee: input.customFee,
    debugRequestId: 'swap-review-fee',
    isCurrent: input.isCurrent,
    measure: async (_stage, operation) => operation(),
    measureRead: async (_stage, operation) => operation()
  })
  return estimated.kind === 'estimated' && estimated.estimate.afterApproval?.combined
    ? estimated.estimate
    : null
}

/** Most a prepared transfer can spend on fees, including the swap that follows a combined approval. */
export function rheaEvmPreparedMaximumFeeWei(
  preparedMaximumFeeWei: string,
  afterApproval: PendingRheaEvmAfterApproval | null
): string {
  const limit = afterApproval?.combined?.limit
  return limit ? (limit.approvalFeeWei + limit.swapFeeWei).toString() : preparedMaximumFeeWei
}

function combinedSwapTierFees(
  preview: RheaEvmFeeEstimate
): Partial<Record<NetworkFeeTier, string>> | undefined {
  const approvalTiers = preview.feeEstimate.tierMaximumFeeWei
  if (!approvalTiers) return undefined
  const combined = preview.afterApproval?.combined
  if (!combined) return approvalTiers
  const approvalGasLimit = BigInt(preview.feeEstimate.gasLimit)
  const selectedMaxFeePerGas = combined.limit.maxFeePerGasWei
  if (approvalGasLimit <= 0n || selectedMaxFeePerGas <= 0n) return approvalTiers
  const swapGasLimit = combined.limit.swapFeeWei / selectedMaxFeePerGas
  const tiers: Partial<Record<NetworkFeeTier, string>> = {}
  for (const tier of ['low', 'standard', 'fast'] as const) {
    const fee = approvalTiers[tier]
    if (!fee) continue
    const approvalFee = BigInt(fee)
    const rate = approvalFee / approvalGasLimit
    tiers[tier] = (approvalFee + swapGasLimit * rate).toString()
  }
  return Object.keys(tiers).length > 0 ? tiers : approvalTiers
}

export function swapEvmTierPreviews(
  preview: RheaEvmFeeEstimate,
  decimals: number,
  symbol: string,
  reviewedTier?: NetworkFeeTier
): NetworkFeePreviews {
  const tierMaximumFeeWei = combinedSwapTierFees(preview)
  return getEvmFeeTierPreviews(
    tierMaximumFeeWei ? { ...preview.feeEstimate, tierMaximumFeeWei } : preview.feeEstimate,
    { decimals, symbol },
    reviewedTier
  )
}
