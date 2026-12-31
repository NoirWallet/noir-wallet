import type { EvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/services/swap/rhea'
import type { NetworkFeeTier, RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { EvmFeeEstimate } from '@/infrastructure/chains/evm'
import { formatBaseUnitAmount } from '@/lib/number-format'
import {
  estimateRheaEvmReview,
  type BlockedSwapReview,
  prepareRheaBitcoinDeposit,
  type PendingRheaEvmAfterApproval,
  type RheaEvmFeeEstimate
} from '@/services/swap/rhea/rhea-review'
import type { WalletOwnedQuoteAsset } from '@/core/chains/contracts/quote-deposit'
import type { ExecutionMode as QuoteDepositExecutionMode } from '@/core/accounts/execution-identity'
import {
  quoteDepositTransferClient,
  type PreparedQuoteDepositTransfer
} from '@/services/swap/quote-deposit-transfer-client'
import { getPreparedSwapNetworkFee } from '@/services/swap/swap-page-model'
import {
  getRheaSwapIssue,
  retrySwapRead,
  rheaSwapClient
} from '@/services/swap/rhea/rhea-swap-client'
import { swapQuoteIssue, type SwapQuoteIssue, isSwapQuoteTimeout } from './swap-quote-error-message'
import type { Translator } from '@/i18n/translator'
import { readNearGasStationFunding } from '@/services/gas-station/near-funding-client'
import { nearGasStationPreviewFundingAmount } from '@/services/gas-station/requirement'
import {
  displayedEvmMaximumFeeWei,
  getEvmFeeTierPreviews,
  type NetworkFeePreviews
} from '@/services/send/network-fee-presentation'

export function swapFormFeeRequired(
  executionKind: RheaSwapReviewView['execution']['kind'] | null
): boolean {
  return (
    executionKind === 'evm-transaction' ||
    executionKind === 'bitcoin-transfer' ||
    executionKind === 'zcash-transfer' ||
    executionKind === 'near-transaction-batch'
  )
}

export function getSwapFormFailure(
  error: unknown,
  stage: 'review' | 'fee',
  refreshing: boolean,
  t?: Translator
): SwapQuoteIssue | null {
  const issue = getRheaSwapIssue(error, t)
  if (issue.reason === 'unavailable' || issue.reason === 'no-route') {
    if (refreshing) return null
    return swapQuoteIssue(stage === 'fee' ? 'fee-unavailable' : 'unavailable', t)
  }
  return refreshing && isSwapQuoteTimeout(error) ? null : issue
}

export interface SwapFormEvmFeePreview {
  readonly amount: string
  readonly symbol: string
  readonly amountRaw: string
  readonly feeSelection: EvmFeeSelection
  readonly feeEstimate: EvmFeeEstimate
  /** Tier totals captured from the original estimate (including swap gas when combined). */
  readonly tierMaximumFeeWei?: Partial<Record<NetworkFeeTier, string>>
  readonly afterApproval: PendingRheaEvmAfterApproval | null
}

export interface SwapFormBitcoinFeePreview {
  readonly amount: string
  readonly symbol: string
  readonly prepared: Extract<PreparedQuoteDepositTransfer, { family: 'bitcoin' }>
}

export interface SwapFormNearFeePreview {
  readonly amount: string
  readonly symbol: string
  readonly amountRaw: string
  readonly maximumNetworkFee: string
  readonly storageReserve: string
  readonly attachedDeposits: string
  readonly fundingAmountRaw: string | null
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

export async function estimateSwapFormEvmFee(input: {
  readonly source: Extract<WalletOwnedQuoteAsset, { family: 'evm' }>
  readonly review: RheaSwapReviewView
  readonly binding: RheaSwapTransactionBinding
  readonly executionMode: QuoteDepositExecutionMode
  readonly capabilities: EvmExecutionCapabilities
  readonly feeTier: NetworkFeeTier
  readonly customFee: Readonly<{ approval: boolean; selection: EvmFeeSelection }> | null
  readonly stationPaysGas: boolean
  readonly allowCombinedApproval: boolean
  readonly isCurrent: () => boolean
}): Promise<
  | { kind: 'estimated'; preview: SwapFormEvmFeePreview }
  | BlockedSwapReview
  | { kind: 'signature-required' }
  | { kind: 'cancelled' }
> {
  const execution = input.review.execution.kind
  if (execution !== 'evm-transaction' && execution !== 'evm-signature') {
    return { kind: 'signature-required' }
  }
  const estimated = await estimateRheaEvmReview({
    source: input.source,
    execution,
    binding: input.binding,
    executionMode: input.executionMode,
    capabilities: input.capabilities,
    allowCombinedApproval: input.allowCombinedApproval,
    feeTier: input.feeTier,
    feeEdit: undefined,
    customFee: input.customFee,
    debugRequestId: 'swap-form-fee',
    isCurrent: input.isCurrent,
    measure: async (_stage, operation) => operation(),
    measureRead: async (_stage, operation) => operation(),
    stationPaysGas: input.stationPaysGas
  })
  if (estimated.kind !== 'estimated') return estimated
  const preview: SwapFormEvmFeePreview = {
    amount: formatBaseUnitAmount(
      estimated.estimate.maximumNetworkFee,
      input.source.networkFeeAsset.metadata.decimals
    ),
    symbol: input.source.networkFeeAsset.metadata.symbol,
    amountRaw: estimated.estimate.maximumNetworkFee,
    feeSelection: estimated.estimate.feeSelection,
    feeEstimate: estimated.estimate.feeEstimate,
    afterApproval: estimated.estimate.afterApproval
  }
  return {
    kind: 'estimated',
    preview: {
      ...preview,
      tierMaximumFeeWei: combinedSwapFormTierFees(preview)
    }
  }
}

export function batchFundingAmount(
  source: WalletOwnedQuoteAsset,
  amountRaw: string,
  fees: Pick<SwapFormNearFeePreview, 'maximumNetworkFee' | 'storageReserve' | 'attachedDeposits'>
) {
  return nearGasStationPreviewFundingAmount({
    nativeBalance: source.networkFeeAsset.balance.availableRaw,
    nativePrincipal: source.asset.asset.kind === 'native' ? amountRaw : '0',
    maximumNetworkFee: fees.maximumNetworkFee,
    storageReserve: fees.storageReserve,
    attachedDeposits: fees.attachedDeposits
  })
}

export async function estimateSwapFormNearFee(input: {
  readonly source: Extract<WalletOwnedQuoteAsset, { family: 'near' }>
  readonly review: RheaSwapReviewView
  readonly binding: RheaSwapTransactionBinding
  readonly executionMode: QuoteDepositExecutionMode
  readonly stationPaysGas: boolean
  readonly isCurrent: () => boolean
}): Promise<SwapFormNearFeePreview | null> {
  if (input.review.execution.kind !== 'near-transaction-batch') {
    throw new Error('The source wallet does not support this swap route.')
  }
  const signing = await rheaSwapClient.prepareExecution(
    input.binding,
    input.executionMode,
    input.stationPaysGas ? { stationPaysGas: true } : undefined
  )
  try {
    if (!input.isCurrent()) return null
    if (signing.kind !== 'batch') {
      throw new Error('The source wallet does not support this swap route.')
    }
    const maximumNetworkFee = signing.review.maximumFeeYocto
    const storageReserve = signing.review.storageReserveYocto
    const attachedDeposits = signing.review.attachedDepositsYocto
    const funding = await readNearGasStationFunding({
      kind: 'rhea-swap',
      quoteHandle: input.review.quoteHandle
    }).catch(() => null)
    if (!input.isCurrent()) return null
    return {
      amount: formatBaseUnitAmount(
        signing.review.networkFeeYocto,
        input.source.networkFeeAsset.metadata.decimals
      ),
      symbol: input.source.networkFeeAsset.metadata.symbol,
      amountRaw: signing.review.networkFeeYocto,
      maximumNetworkFee,
      storageReserve,
      attachedDeposits,
      fundingAmountRaw: funding?.amountRaw ?? null
    }
  } finally {
    await rheaSwapClient.cancelExecution(input.binding.quoteHandle).catch(() => {})
  }
}

export async function prepareSwapFormBitcoinFee(input: {
  readonly source: Extract<WalletOwnedQuoteAsset, { family: 'bitcoin' }>
  readonly review: RheaSwapReviewView
  readonly binding: RheaSwapTransactionBinding
  readonly feeTier: NetworkFeeTier
  readonly executionMode: QuoteDepositExecutionMode
  readonly isCurrent: () => boolean
}): Promise<SwapFormBitcoinFeePreview | null> {
  const prepared = await prepareRheaBitcoinDeposit(input)
  let retained = false
  try {
    if (!input.isCurrent()) return null
    if (prepared.family !== 'bitcoin') {
      throw new Error('The source wallet does not support this swap route.')
    }
    const fee = getPreparedSwapNetworkFee(prepared)
    if (!fee) throw new Error('Could not estimate the Bitcoin network fee.')
    retained = true
    return { amount: fee.amount, symbol: fee.symbol, prepared }
  } finally {
    if (!retained) await quoteDepositTransferClient.reject(prepared).catch(() => {})
  }
}

export function previewSwapFormEvmTier(
  preview: SwapFormEvmFeePreview,
  tier: NetworkFeeTier,
  decimals: number
): SwapFormEvmFeePreview {
  if (preview.feeSelection.kind !== 'tier' || preview.feeSelection.tier === tier) return preview
  const approvalFee = preview.feeEstimate.tierMaximumFeeWei?.[tier]
  if (!approvalFee) return preview
  const amountRaw = swapFormEvmTierMaximumFeeWei(preview)?.[tier]
  if (!amountRaw) return preview
  // The approval fee estimate remains an approval estimate; the displayed total includes the swap.
  const gasLimit = BigInt(preview.feeEstimate.gasLimit)
  const nextRate =
    gasLimit > 0n ? BigInt(approvalFee) / gasLimit : BigInt(preview.feeEstimate.maxFeePerGasWei)
  return {
    ...preview,
    amountRaw,
    amount: formatBaseUnitAmount(amountRaw, decimals),
    feeSelection: { kind: 'tier', tier },
    feeEstimate: {
      ...preview.feeEstimate,
      maximumFeeWei: approvalFee,
      maxFeePerGasWei: nextRate.toString(),
      ...(preview.feeEstimate.transactionType === 'legacy'
        ? { gasPriceWei: nextRate.toString() }
        : {})
    }
  }
}

export function swapFormEvmTierMaximumFeeWei(
  preview: SwapFormEvmFeePreview
): Partial<Record<NetworkFeeTier, string>> | undefined {
  return preview.tierMaximumFeeWei ?? combinedSwapFormTierFees(preview)
}

/**
 * Rebuild a review estimate from a wallet-paid approval when Gas Station has
 * not re-estimated yet. Combined approval+swap still needs the swap fee.
 */
export function rheaEvmPreparedReviewEstimate(input: {
  readonly stationEstimate: RheaEvmFeeEstimate | null
  readonly preparedFeeEstimate: EvmFeeEstimate | null
  readonly afterApproval: PendingRheaEvmAfterApproval | null
  readonly selection: EvmFeeSelection
}): RheaEvmFeeEstimate | null {
  if (input.stationEstimate) return input.stationEstimate
  if (!input.preparedFeeEstimate) return null
  const combined = input.afterApproval?.combined
  return {
    maximumNetworkFee: combined
      ? (combined.limit.approvalFeeWei + combined.limit.swapFeeWei).toString()
      : input.preparedFeeEstimate.maximumFeeWei,
    feeEstimate: input.preparedFeeEstimate,
    feeSelection: combined?.feeSelection ?? input.selection,
    afterApproval: input.afterApproval
  }
}

/** Combined approval+swap fee for Gas Station reservation and review display. */
export function rheaEvmReviewMaximumFeeWei(
  estimate: RheaEvmFeeEstimate,
  selection: EvmFeeSelection
): string {
  if (!estimate.afterApproval?.combined) {
    return (
      displayedEvmMaximumFeeWei(selection, estimate.feeEstimate, estimate.maximumNetworkFee) ??
      estimate.maximumNetworkFee
    )
  }
  if (selection.kind === 'tier') {
    const combinedTiers = combinedSwapFormTierFees({
      amount: '',
      symbol: '',
      amountRaw: estimate.maximumNetworkFee,
      feeSelection: estimate.feeSelection,
      feeEstimate: estimate.feeEstimate,
      afterApproval: estimate.afterApproval
    })
    const tierFee = combinedTiers?.[selection.tier]
    if (tierFee) return tierFee
  }
  return estimate.maximumNetworkFee
}

/** Most a prepared transfer can spend on fees, including the swap that follows a combined approval. */
export function rheaEvmPreparedMaximumFeeWei(
  preparedMaximumFeeWei: string,
  afterApproval: PendingRheaEvmAfterApproval | null
): string {
  const limit = afterApproval?.combined?.limit
  return limit ? (limit.approvalFeeWei + limit.swapFeeWei).toString() : preparedMaximumFeeWei
}

/** Whether a prepared transfer stays within the fee and approval steps the user reviewed. */
export function rheaEvmPreparationMatchesReview(
  prepared: {
    readonly maximumFeeWei: string
    readonly afterApproval: PendingRheaEvmAfterApproval | null
  },
  reviewed: {
    readonly maximumFeeWei: string | null
    readonly afterApproval: PendingRheaEvmAfterApproval | null
  }
): boolean {
  const next = prepared.afterApproval
  const previous = reviewed.afterApproval
  if (
    Boolean(next) !== Boolean(previous) ||
    Boolean(next?.combined) !== Boolean(previous?.combined) ||
    next?.approval.token !== previous?.approval.token ||
    next?.approval.spender !== previous?.approval.spender ||
    next?.approval.amountRaw !== previous?.approval.amountRaw
  ) {
    return false
  }
  return (
    reviewed.maximumFeeWei === null ||
    BigInt(rheaEvmPreparedMaximumFeeWei(prepared.maximumFeeWei, next)) <=
      BigInt(reviewed.maximumFeeWei)
  )
}

function combinedSwapFormTierFees(
  preview: SwapFormEvmFeePreview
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

export function swapFormEvmTierPreviews(
  preview: SwapFormEvmFeePreview,
  decimals: number,
  symbol: string,
  reviewedTier?: NetworkFeeTier
): NetworkFeePreviews {
  const tierMaximumFeeWei = swapFormEvmTierMaximumFeeWei(preview)
  return getEvmFeeTierPreviews(
    tierMaximumFeeWei ? { ...preview.feeEstimate, tierMaximumFeeWei } : preview.feeEstimate,
    { decimals, symbol },
    reviewedTier
  )
}
