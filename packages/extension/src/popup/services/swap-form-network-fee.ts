import type {
  RheaSwapQuoteView,
  RheaSwapReviewView,
  RheaSwapToken
} from '@/core/services/rhea-swap'
import type { NetworkFeeTier, RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { EvmFeeEstimate, EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { PortfolioReadModel } from '@/core/portfolio'
import { formatBaseUnitAmount } from '@/lib/number-format'
import {
  estimateRheaEvmReview,
  type PendingRheaEvmAfterApproval,
  type RheaEvmFeeEstimate
} from '@/popup/services/rhea-evm-review'
import {
  createRheaSwapBinding,
  quoteDepositTransferClient,
  resolveRheaSwapDestinationIdentity,
  type PreparedQuoteDepositTransfer,
  type QuoteDepositExecutionMode,
  type WalletOwnedQuoteAsset
} from '@/popup/services/quote-deposit-transfer-client'
import { getPreparedSwapNetworkFee } from '@/popup/services/swap-page-model'
import {
  getRheaSwapErrorMessage,
  retrySwapRead,
  rheaSwapClient
} from '@/popup/services/rhea-swap-client'
import { EvmWalletClientError } from '@/popup/services/evm-wallet-client'
import {
  getEvmFeeTierPreviews,
  type NetworkFeePreviews
} from '@/popup/services/network-fee-presentation'

export function swapFormFeeEnabled(input: {
  readonly ordinarySwap: boolean
  readonly crossChainSend?: boolean
  readonly shieldConfidentialSwap: boolean
  readonly viewStep: 'input' | 'review' | 'approval-pending'
  readonly recoveringApproval: boolean
  readonly preparingReview: boolean
}): boolean {
  return (
    (input.ordinarySwap || input.crossChainSend === true) &&
    !input.shieldConfidentialSwap &&
    input.viewStep === 'input' &&
    !input.recoveringApproval &&
    !input.preparingReview
  )
}

export function ordinarySwapFormFeeEnabled(
  input: Parameters<typeof swapFormFeeEnabled>[0]
): boolean {
  return swapFormFeeEnabled(input)
}

export function swapFormFeeRequired(
  executionKind: RheaSwapReviewView['execution']['kind'] | null
): boolean {
  return (
    executionKind === 'evm-transaction' ||
    executionKind === 'bitcoin-transfer' ||
    executionKind === 'zcash-transfer'
  )
}

export interface SwapFormEvmFeePreview {
  readonly amount: string
  readonly symbol: string
  readonly amountRaw: string
  readonly feeSelection: EvmFeeSelection
  readonly feeEstimate: EvmFeeEstimate
  readonly afterApproval: PendingRheaEvmAfterApproval | null
  readonly estimate: RheaEvmFeeEstimate
  readonly stationPaysGas: boolean
}

export interface SwapFormBitcoinFeePreview {
  readonly amount: string
  readonly symbol: string
  readonly prepared: Extract<PreparedQuoteDepositTransfer, { family: 'bitcoin' }>
}

export async function prepareOrdinarySwapFormReview(input: {
  readonly quote: RheaSwapQuoteView
  readonly tokenIn: RheaSwapToken
  readonly tokenOut: RheaSwapToken
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly requestedAmount: string
  readonly isCurrent: () => boolean
}): Promise<RheaSwapReviewView | null> {
  const review = await retrySwapRead(
    () => rheaSwapClient.prepare(input.quote.quoteHandle),
    input.isCurrent
  )
  if (!input.isCurrent()) return null
  const quotedAmountMatches =
    input.swapType === 'EXACT_OUTPUT'
      ? review.estimatedOut === input.requestedAmount
      : review.amountIn === input.requestedAmount
  if (
    review.quoteHandle !== input.quote.quoteHandle ||
    review.recipient !== input.quote.recipient ||
    !quotedAmountMatches
  ) {
    throw new Error('Swap review does not match the requested transfer.')
  }
  return review
}

export function createOrdinarySwapFormBinding(input: {
  readonly source: WalletOwnedQuoteAsset
  readonly tokenIn: RheaSwapToken
  readonly tokenOut: RheaSwapToken
  readonly quote: RheaSwapQuoteView
  readonly review: RheaSwapReviewView
  readonly portfolio: PortfolioReadModel | null
  readonly confidentiality?: 'basic'
}): RheaSwapTransactionBinding {
  const destination = resolveRheaSwapDestinationIdentity(input.tokenOut, input.portfolio)
  return createRheaSwapBinding({
    source: input.source,
    destinationAssetId: destination.assetId,
    destinationChainId: destination.chainId,
    tokenIn: input.tokenIn,
    tokenOut: input.tokenOut,
    quote: input.quote,
    review: input.review,
    ...(input.confidentiality === undefined ? {} : { confidentiality: input.confidentiality })
  })
}

export async function estimateOrdinarySwapFormEvmFee(input: {
  readonly source: Extract<WalletOwnedQuoteAsset, { family: 'evm' }>
  readonly review: RheaSwapReviewView
  readonly binding: RheaSwapTransactionBinding
  readonly executionMode: QuoteDepositExecutionMode
  readonly isHardwareWallet: boolean
  readonly isLedgerWallet: boolean
  readonly feeTier: NetworkFeeTier
  readonly customFee: Readonly<{ approval: boolean; selection: EvmFeeSelection }> | null
  readonly stationPaysGas: boolean
  readonly allowStationFallback?: boolean
  readonly allowCombinedApproval?: boolean
  readonly isCurrent: () => boolean
}): Promise<
  | { kind: 'estimated'; preview: SwapFormEvmFeePreview }
  | { kind: 'blocked'; notice: string }
  | { kind: 'signature-required' }
  | { kind: 'cancelled' }
> {
  const execution = input.review.execution.kind
  if (execution !== 'evm-transaction' && execution !== 'evm-signature') {
    return { kind: 'signature-required' }
  }
  const estimate = (stationPaysGas: boolean) =>
    estimateRheaEvmReview({
      source: input.source,
      execution,
      binding: input.binding,
      executionMode: input.executionMode,
      isHardwareWallet: input.isHardwareWallet,
      isLedgerWallet: input.isLedgerWallet,
      allowCombinedApproval: input.allowCombinedApproval !== false,
      feeTier: input.feeTier,
      feeEdit: undefined,
      customFee: input.customFee,
      debugRequestId: 'swap-form-fee',
      isCurrent: input.isCurrent,
      measure: async (_stage, operation) => operation(),
      measureRead: async (_stage, operation) => operation(),
      stationPaysGas
    })
  let usedStationPaysGas = input.stationPaysGas
  let estimated
  try {
    estimated = await estimate(input.stationPaysGas)
  } catch (error) {
    if (
      input.stationPaysGas ||
      input.allowStationFallback !== true ||
      !(error instanceof EvmWalletClientError) ||
      error.code !== 'insufficient-funds'
    ) {
      throw error
    }
    estimated = await estimate(true)
    usedStationPaysGas = true
  }
  // Combined Approve + Swap checks return blocked instead of throwing when leftover native cannot cover both fees.
  if (
    estimated.kind === 'blocked' &&
    estimated.reason === 'insufficient-funds' &&
    !usedStationPaysGas &&
    input.allowStationFallback === true
  ) {
    estimated = await estimate(true)
    usedStationPaysGas = true
  }
  if (estimated.kind !== 'estimated') return estimated
  return {
    kind: 'estimated',
    preview: {
      amount: formatBaseUnitAmount(
        estimated.estimate.maximumNetworkFee,
        input.source.networkFeeAsset.metadata.decimals
      ),
      symbol: input.source.networkFeeAsset.metadata.symbol,
      amountRaw: estimated.estimate.maximumNetworkFee,
      feeSelection: estimated.estimate.feeSelection,
      feeEstimate: estimated.estimate.feeEstimate,
      afterApproval: estimated.estimate.afterApproval,
      estimate: estimated.estimate,
      stationPaysGas: usedStationPaysGas
    }
  }
}

export async function prepareOrdinarySwapFormBitcoinFee(input: {
  readonly source: Extract<WalletOwnedQuoteAsset, { family: 'bitcoin' }>
  readonly review: RheaSwapReviewView
  readonly binding: RheaSwapTransactionBinding
  readonly feeTier: NetworkFeeTier
  readonly executionMode: QuoteDepositExecutionMode
  readonly isCurrent: () => boolean
}): Promise<SwapFormBitcoinFeePreview | null> {
  if (
    input.review.execution.kind !== 'bitcoin-transfer' ||
    !input.review.execution.target ||
    input.review.execution.amountRaw !== input.review.amountIn
  ) {
    throw new Error('Bitcoin transaction amount differs from the quote. Get a new quote.')
  }
  const prepared = await quoteDepositTransferClient.prepare({
    source: input.source,
    depositAddress: input.review.execution.target,
    amountRaw: input.review.amountIn,
    rheaSwapBinding: input.binding,
    feeTier: input.feeTier,
    executionMode: input.executionMode
  })
  if (!input.isCurrent()) {
    await quoteDepositTransferClient.reject(prepared).catch(() => {})
    return null
  }
  if (prepared.family !== 'bitcoin') {
    await quoteDepositTransferClient.reject(prepared).catch(() => {})
    throw new Error('The source wallet does not support this swap route.')
  }
  const fee = getPreparedSwapNetworkFee(prepared)
  if (!fee) {
    await quoteDepositTransferClient.reject(prepared).catch(() => {})
    throw new Error('Could not estimate the Bitcoin network fee.')
  }
  return { amount: fee.amount, symbol: fee.symbol, prepared }
}

export function swapFormEvmTierMaximumFeeWei(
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
    tiers[tier] = (approvalFee + swapGasLimit * (approvalFee / approvalGasLimit)).toString()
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

export function swapFormFeeErrorMessage(error: unknown): string {
  return getRheaSwapErrorMessage(error)
}
