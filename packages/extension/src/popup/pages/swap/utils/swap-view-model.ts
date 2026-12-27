import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatChainName } from '@/lib/format'
import type { SwapApprovalProgress, SwapReviewDetails } from '@/core/swap/swap-approval-types'
import { calculateSwapPriceImpact, formatSwapReviewFiat } from '@/services/swap/swap-estimate'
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
  return {
    senderAddress: state.refundAddress || state.submittedApproval?.owner,
    recipient: state.quote?.recipient,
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

export function presentSwapReviewAmounts(state: SwapPageState): {
  readonly amountIn: string
  readonly amountOut: string
  readonly minAmountOut: string
  readonly priceImpact: number | undefined
  readonly fromFiat: string
  readonly toFiat: string
} {
  if (state.confidentialReview && state.tokenOut) {
    const amountOut = formatBaseUnitDecimalAmount(
      state.confidentialReview.expectedOutputRaw,
      state.tokenOut.decimals
    )
    return {
      amountIn: state.amountIn,
      amountOut,
      minAmountOut: state.confidentialReview.minimumOutputRaw,
      priceImpact: calculateSwapPriceImpact({
        amountIn: state.amountIn,
        amountOut,
        tokenInPrice: undefined,
        tokenOutPrice: undefined
      }),
      fromFiat: state.fromFiat,
      toFiat: formatSwapReviewFiat(amountOut, undefined)
    }
  }
  if (state.nativeReview && state.tokenOut) {
    const amountOut = formatBaseUnitDecimalAmount(
      state.nativeReview.expectedOutputRaw,
      state.tokenOut.decimals
    )
    return {
      amountIn: state.amountIn,
      amountOut,
      minAmountOut: state.nativeReview.minimumOutputRaw,
      priceImpact: calculateSwapPriceImpact({
        amountIn: state.amountIn,
        amountOut,
        tokenInPrice: undefined,
        tokenOutPrice: undefined
      }),
      fromFiat: state.fromFiat,
      toFiat: state.toFiat
    }
  }
  if (state.review && state.tokenIn && state.tokenOut) {
    const amountIn = formatBaseUnitDecimalAmount(state.review.amountIn, state.tokenIn.decimals)
    const amountOut = formatBaseUnitDecimalAmount(
      state.review.estimatedOut,
      state.tokenOut.decimals
    )
    return {
      amountIn,
      amountOut,
      minAmountOut: state.review.minAmountOut,
      priceImpact: calculateSwapPriceImpact({
        amountIn,
        amountOut,
        tokenInPrice: undefined,
        tokenOutPrice: undefined
      }),
      fromFiat: formatSwapReviewFiat(amountIn, undefined) || state.fromFiat,
      toFiat: formatSwapReviewFiat(amountOut, undefined) || state.toFiat
    }
  }
  return {
    amountIn: state.amountIn,
    amountOut: state.amountOut,
    minAmountOut: '',
    priceImpact: undefined,
    fromFiat: state.fromFiat,
    toFiat: state.toFiat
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
