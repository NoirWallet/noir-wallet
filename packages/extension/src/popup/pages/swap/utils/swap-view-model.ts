import { formatBaseUnitDecimalAmount, parsePositiveDisplayUnitAmount } from '@/lib/number-format'
import { formatChainName } from '@/lib/format'
import type { SwapApprovalProgress, SwapReviewDetails } from '@/core/swap/swap-approval-types'
import { calculateSwapPriceImpact, getSwapAmountValues } from '@/services/swap/swap-estimate'
import type { SwapPageState } from '@/popup/pages/swap/swap-state'

export function presentSwapApproval(state: SwapPageState): SwapApprovalProgress | undefined {
  const combined = state.combinedProgress
  const origin = state.submittedApproval?.graph.segments.find(segment => segment.role === 'origin')
  const chainId =
    origin?.target.kind === 'onchain'
      ? origin.target.chainId
      : combined && state.tokenIn
        ? `eip155:${state.tokenIn.rheaChainId}`
        : null
  if (!chainId) return undefined
  const failed = state.approvalFailed || combined?.status === 'approval-failed'
  const confirmed = combined
    ? combined.status !== 'approving' &&
      (combined.status !== 'review-required' || !!combined.approvalHash)
    : state.recoveringApproval || Boolean(state.approvalError)
  return {
    chainId,
    networkName:
      state.enabledChains?.find(chain => chain.id === chainId)?.displayName ??
      formatChainName(state.tokenIn?.blockchain || chainId),
    transactionHash: combined?.approvalHash ?? origin?.evidence?.transactionHash,
    status: failed ? 'failed' : confirmed ? 'confirmed' : 'confirming'
  }
}

export function presentSwapReviewDetails(state: SwapPageState): SwapReviewDetails {
  const native = state.domain === 'shield' ? state.nativeReview : null
  const senderAddress =
    native?.sourceAddress || state.refundAddress || state.submittedApproval?.owner
  return {
    senderAddress,
    recipient:
      native?.recipientType === 'CONFIDENTIAL_INTENTS'
        ? undefined
        : state.signingReview?.kind === 'exchange'
          ? senderAddress
          : (native?.destination.recipient ?? state.quote?.recipient),
    privateRecipient: state.domain === 'private',
    fee: state.sourceNetworkFee
      ? {
          value: state.sourceNetworkFee.amount,
          symbol: state.sourceNetworkFee.symbol,
          label: state.preparedTransfer?.family === 'evm' ? 'Max network fee' : 'Network fee'
        }
      : undefined
  }
}

export function presentSwapReviewAmounts(state: SwapPageState) {
  const direct = state.signingReview?.kind === 'exchange'
  const shield =
    state.domain === 'shield'
      ? state.privatePath === 'native-zec'
        ? state.nativeReview
        : state.confidentialReview
      : null
  const review = state.domain !== 'shield' && !direct ? state.review : null
  const inputRaw = shield
    ? 'amountZats' in shield
      ? shield.amountZats
      : shield.sourceAmountRaw
    : review?.amountIn
  const outputRaw = shield?.expectedOutputRaw ?? review?.estimatedOut
  const amountIn =
    inputRaw && state.tokenIn
      ? formatBaseUnitDecimalAmount(inputRaw, state.tokenIn.decimals)
      : state.amountIn
  const amountOut =
    outputRaw && state.tokenOut
      ? formatBaseUnitDecimalAmount(outputRaw, state.tokenOut.decimals)
      : state.amountOut
  const values = {
    amountIn,
    amountOut,
    tokenInPrice: state.tokenInPrice,
    tokenOutPrice: state.tokenOutPrice
  }
  return {
    amountIn,
    amountOut,
    minAmountOut:
      direct && state.tokenOut
        ? (parsePositiveDisplayUnitAmount(amountOut, state.tokenOut.decimals) ?? '')
        : (shield?.minimumOutputRaw ?? review?.minAmountOut ?? ''),
    priceImpact: review || shield ? calculateSwapPriceImpact(values) : undefined,
    ...getSwapAmountValues(values)
  }
}

export function presentSwapProvider(state: SwapPageState): {
  readonly providerName: string | undefined
  readonly showProviderCard: boolean
} {
  if (state.domain === 'shield') {
    return {
      providerName: state.amountOut ? 'near-confidential' : undefined,
      showProviderCard: Boolean(state.amountOut)
    }
  }
  return {
    providerName: state.quote?.router,
    showProviderCard: true
  }
}
