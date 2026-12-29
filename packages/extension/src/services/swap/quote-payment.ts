import type { FeeTier } from '@/config/fee'
import { ZEC_DECIMALS } from '@/config/wallet'
import type { GasStationFundingContinuation } from '@/core/gas-station/funding-task'
import type { SwapApprovalContinuation } from '@/core/swap/swap-approval-types'
import { getRheaSwapQuoteDeadline } from '@/core/transactions/rhea-swap-quote-validity'
import {
  previewFeeZats,
  resolveReviewedPayment,
  selectDepositFee,
  type DepositEstimate
} from '@/core/zcash/fee-policy'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { nearGasStationPreviewFundingAmount } from '@/services/gas-station/requirement'
import { nearGasStationReviewDraft } from '@/services/gas-station/review'
import type { Network } from '@/types'
import { createRheaSwapBinding } from './quote-deposit-transfer-client'
import type {
  RheaSwapNearTransactionBatchReview,
  RheaSwapQuoteView,
  RheaSwapReviewView,
  RheaSwapToken
} from './rhea'
import { getSwapSubmissionErrorMessage } from './rhea/rhea-swap-client'

export interface QuoteSubmissionScope {
  readonly network: Network
  readonly walletId: string | null
  readonly accountId: string | null
}

export type QuoteSubmissionRoute = Pick<
  SwapApprovalContinuation,
  | 'sourceMode'
  | 'destinationMode'
  | 'customRecipient'
  | 'amountIn'
  | 'recipientAddress'
  | 'quoteRequestKey'
  | 'purpose'
> & { readonly kind: 'swap' | 'transfer' }

type SwapContinuation = Extract<GasStationFundingContinuation, { kind: 'swap' }>

export function buildSwapStationPayment(
  route: QuoteSubmissionRoute,
  input: Parameters<typeof createRheaSwapBinding>[0],
  fees: Pick<SwapContinuation, 'approvalMode' | 'allowCombinedApproval'> & {
    readonly nearReview: RheaSwapNearTransactionBatchReview | null
    readonly feeRaw: string
    readonly maximumNetworkFee?: string
  }
) {
  const { source, quote, review } = input
  const binding = createRheaSwapBinding(input)
  const { nearReview, feeRaw, maximumNetworkFee = feeRaw } = fees
  const chainId = source.chain.chain.id
  const sourceAddress = source.refundAddress
  const recipientAddress = route.recipientAddress || quote.recipient
  const nativeBalance = source.networkFeeAsset.balance.availableRaw
  const isNative = source.asset.asset.kind === 'native'
  const feeKey = `${quote.quoteHandle}:${feeRaw}`
  const base = {
    intentKey: quote.quoteHandle,
    sourceAddress,
    nativeBalance,
    nativePrincipal: isNative ? review.amountIn : '0',
    maximumNetworkFee,
    chainId,
    feeKey
  }
  const nearDraft =
    nearReview &&
    nearGasStationReviewDraft({
      ...base,
      storageReserve: nearReview.storageReserveYocto,
      attachedDeposits: nearReview.attachedDepositsYocto
    })
  const continuation: SwapContinuation = {
    kind: 'swap',
    quoteHandle: quote.quoteHandle,
    binding,
    executionMode: route.sourceMode,
    allowCombinedApproval: fees.allowCombinedApproval,
    approvalMode: fees.approvalMode,
    sourceChainId: chainId,
    sourceAssetId: source.asset.asset.id,
    sourceAddress,
    sourceAssetKind: isNative ? 'native' : 'token',
    nativeBalanceRaw: nativeBalance,
    amountIn: route.kind === 'swap' ? route.amountIn : review.amountIn,
    destinationAssetId: binding.destination.assetId,
    recipientAddress,
    destinationMode: route.destinationMode,
    customRecipient: route.customRecipient,
    ...(route.quoteRequestKey ? { quoteRequestKey: route.quoteRequestKey } : {}),
    ...(route.purpose ? { purpose: route.purpose } : {})
  }
  return {
    feeKey,
    draft: nearDraft ?? base,
    describeError: getSwapSubmissionErrorMessage,
    expiresAt: getRheaSwapQuoteDeadline(quote),
    continuation,
    activity: {
      kind: 'swap' as const,
      senderAddress: sourceAddress,
      recipientAddress,
      recipientChainId: route.kind === 'swap' ? chainId : binding.destination.chainId,
      assetId: source.asset.asset.id,
      amountRaw: review.amountIn,
      feeAssetId: source.networkFeeAsset.asset.id,
      feeLimitRaw:
        nearDraft && route.kind === 'swap'
          ? (nearGasStationPreviewFundingAmount(nearDraft) ?? feeRaw)
          : maximumNetworkFee
    }
  }
}

export function previewDepositFee(
  feeTier: FeeTier,
  feeEstimate: Parameters<typeof selectDepositFee>[0] & {
    feeByTier: Record<FeeTier, number | null>
  }
) {
  const selected = selectDepositFee(feeEstimate, feeTier)
  const feeZats = selected.feeZats ?? previewFeeZats(feeTier, feeEstimate.feeByTier[feeTier])
  return {
    selected,
    amount: formatBaseUnitDecimalAmount(String(feeZats), ZEC_DECIMALS),
    symbol: 'ZEC'
  }
}

export async function reviewZcashDepositFee(
  feeTier: FeeTier,
  feeEstimate: Parameters<typeof previewDepositFee>[1] & { retry: () => void },
  estimate?: () => Promise<DepositEstimate>
) {
  const { selected, amount } = previewDepositFee(feeTier, feeEstimate)
  const payment = estimate
    ? resolveReviewedPayment(selected, selected, await estimate())
    : selected.ready
      ? selected.payment
      : null
  if (!payment) {
    if (estimate) feeEstimate.retry()
    return null
  }
  return { ...payment, feeTier, fee: amount }
}

export function rheaZcashDeposit(
  {
    depositAddress,
    tokenIn,
    tokenOut
  }: {
    depositAddress: string
    tokenIn: RheaSwapToken | null
    tokenOut: RheaSwapToken | null
  },
  quote: RheaSwapQuoteView,
  review: RheaSwapReviewView
) {
  return {
    to: depositAddress,
    amount: formatBaseUnitDecimalAmount(review.amountIn, ZEC_DECIMALS),
    displayTo: quote.recipient,
    quoteBinding: {
      provider: 'rhea-cross-chain-dex' as const,
      quoteHandle: quote.quoteHandle,
      executionId: review.executionId,
      router: review.router,
      isCrossChain: review.isCrossChain,
      destinationChain: tokenOut?.blockchain,
      depositAddress,
      originAsset: tokenIn?.assetId,
      destinationAsset: tokenOut?.assetId,
      expectedAmountOut: review.estimatedOut,
      minAmountOut: review.minAmountOut,
      recipient: quote.recipient,
      deadline: getRheaSwapQuoteDeadline(quote)
    }
  }
}
