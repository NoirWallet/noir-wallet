import { isZecToken } from '@/services/swap/intents/intents-api'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { calculateSwapPriceImpact, formatSwapReviewFiat } from '@/services/swap/swap-estimate'
import type { SwapPageState } from '@/popup/pages/swap/store/swap-page-store'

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

export function isZecSwapToken(token: SwapPageState['tokenIn']): boolean {
  return Boolean(token && isZecToken(token))
}
