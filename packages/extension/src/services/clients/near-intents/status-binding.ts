import Big from 'big.js'
import type { QuoteBinding } from '@/types/wallet'
import type { SwapStatus } from './types'

export function evaluateNearIntentsStatusQuoteBinding(
  binding: QuoteBinding,
  status: SwapStatus,
  destinationDecimals?: number
): 'valid' | 'mismatch' | 'unknown' {
  if (binding.originAsset && status.originAsset && status.originAsset !== binding.originAsset) {
    return 'mismatch'
  }
  if (
    binding.destinationAsset &&
    status.destinationAsset &&
    status.destinationAsset !== binding.destinationAsset
  ) {
    return 'mismatch'
  }
  const actualAmount = status.swapDetails?.amountOutFormatted
  if (!binding.minAmountOut || !actualAmount) return 'valid'
  if (
    destinationDecimals === undefined ||
    !Number.isSafeInteger(destinationDecimals) ||
    destinationDecimals < 0 ||
    !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(actualAmount)
  ) {
    return 'unknown'
  }
  return new Big(actualAmount).times(new Big(10).pow(destinationDecimals)).lt(binding.minAmountOut)
    ? 'mismatch'
    : 'valid'
}
