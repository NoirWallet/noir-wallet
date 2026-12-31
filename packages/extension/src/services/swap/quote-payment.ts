import type { FeeTier } from '@/config/fee'
import { ZEC_DECIMALS } from '@/config/wallet'
import type { GasStationFundingContinuation } from '@/core/gas-station/funding-task'
import type { SwapApprovalContinuation } from '@/core/swap/swap-approval-types'
import type { ZcashTransactionResult } from '@/core/transactions/transaction-result'
import { ZCASH_FEE_QUOTE_EXPIRED } from '@/core/zcash/transfer-result'
import { getRheaSwapQuoteDeadline } from '@/core/transactions/rhea-swap-quote-validity'
import {
  previewFeeZats,
  resolveReviewedPayment,
  selectDepositFee,
  type DepositEstimate
} from '@/core/zcash/fee-policy'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { nearSwapWalletFeeRaw } from './swap-page-model'
import { nearGasStationReviewDraft } from '@/services/gas-station/review'
import type { Network } from '@/types'
import {
  createRheaSwapBinding,
  type submitZcashQuoteDeposit
} from './quote-deposit-transfer-client'
import { rheaFeePurpose } from './rhea/rhea-swap-model'
import type {
  PrivateQuotePurpose,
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
  fees: Pick<SwapContinuation, 'approvalMode' | 'allowCombinedApproval' | 'feeSelection'> & {
    readonly nativePrincipalRaw?: string | null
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
    nativePrincipal: fees.nativePrincipalRaw ?? (isNative ? review.amountIn : '0'),
    maximumNetworkFee,
    chainId,
    feeKey
  }
  const nearDraft =
    nearReview &&
    nearGasStationReviewDraft({
      ...base,
      scope: JSON.stringify([chainId, sourceAddress, quote.quoteHandle]),
      action: { kind: 'rhea-swap', quoteHandle: quote.quoteHandle }
    })
  const continuation: SwapContinuation = {
    kind: 'swap',
    quoteHandle: quote.quoteHandle,
    binding,
    executionMode: route.sourceMode,
    feeSelection: fees.feeSelection,
    allowCombinedApproval: fees.allowCombinedApproval,
    approvalMode: fees.approvalMode,
    sourceChainId: chainId,
    sourceAssetId: source.asset.asset.id,
    sourceAddress,
    sourceAssetKind: isNative ? 'native' : 'token',
    nativeBalanceRaw: nativeBalance,
    amountIn: route.amountIn,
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
      recipientChainId: binding.destination.chainId,
      assetId: source.asset.asset.id,
      amountRaw: review.amountIn,
      feeAssetId: source.networkFeeAsset.asset.id,
      feeLimitRaw: nearReview ? (nearSwapWalletFeeRaw(nearReview) ?? feeRaw) : maximumNetworkFee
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

interface DepositFeeSelection {
  feeTier: FeeTier
  feeEstimate?: Parameters<typeof selectDepositFee>[0]
}

export function isReviewedZcashFeeCurrent(
  reviewed: DepositFeeSelection,
  current: DepositFeeSelection
) {
  const previous = reviewed.feeEstimate
  const latest = current.feeEstimate
  return Boolean(
    previous &&
    latest &&
    reviewed.feeTier === current.feeTier &&
    latest.feeZats === previous.feeZats &&
    latest.feeQuote?.id === previous.feeQuote?.id &&
    latest.nu8?.quoteId === previous.nu8?.quoteId &&
    !latest.loading &&
    !latest.error
  )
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

export function reviewedZcashDepositAmount(
  quote: RheaSwapQuoteView | null,
  review: RheaSwapReviewView | null | undefined,
  depositAddress: string
) {
  if (
    !depositAddress ||
    !quote ||
    !review ||
    review.quoteHandle !== quote.quoteHandle ||
    review.execution.kind !== 'zcash-transfer' ||
    review.execution.target !== depositAddress ||
    review.execution.amountRaw !== review.amountIn
  )
    return null
  return formatBaseUnitDecimalAmount(review.amountIn, ZEC_DECIMALS)
}

export function resolveZcashDepositOutcome(
  result: Awaited<ReturnType<typeof submitZcashQuoteDeposit>>,
  amount: string,
  provider: 'rhea-cross-chain-dex' | 'near-intents'
) {
  if (result.step !== 'success' && result.step !== 'pending' && result.step !== 'failed')
    return result
  if (
    result.step === 'success' ||
    (provider === 'near-intents' && (result.step === 'pending' || result.txHash))
  ) {
    return { step: 'submitted' as const, result }
  }
  if (result.failureCode === ZCASH_FEE_QUOTE_EXPIRED) return { step: 'refresh-fee' as const }
  if (provider === 'near-intents') return { step: 'error' as const, error: result.error }
  const data: ZcashTransactionResult = {
    type: 'zcash',
    step: result.step,
    amount,
    error: result.error,
    ...(result.step === 'pending'
      ? {
          accountKey: result.accountKey,
          transactionId: result.transactionId,
          timestamp: result.timestamp
        }
      : { customTitle: 'Swap not completed' })
  }
  return { step: 'result' as const, data }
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
  review: RheaSwapReviewView,
  purpose: PrivateQuotePurpose
) {
  const amount = reviewedZcashDepositAmount(quote, review, depositAddress)
  if (!amount) throw new Error('Swap quote changed. Review again.')
  return {
    to: depositAddress,
    amount,
    displayTo: quote.recipient,
    quoteBinding: {
      provider: 'rhea-cross-chain-dex' as const,
      ...(rheaFeePurpose(purpose) === 'send' ? { userAction: 'transfer' as const } : {}),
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
