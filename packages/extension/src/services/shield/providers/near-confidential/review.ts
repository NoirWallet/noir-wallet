import type { ConfidentialFundingReview } from '@/core/transactions/confidential-funding'
import { shieldSameDecimalsQuoteDifferenceRaw } from '@/core/dapp/shield-dapp-projection'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'

export function shieldApprovalQuoteFields(
  review: ConfidentialFundingReview,
  source: Readonly<{ decimals: number; symbol: string }>,
  destination: Readonly<{ decimals: number; symbol: string }>
): Readonly<{
  sourceAddress: string
  expectedReceive: string
  expectedSymbol: string
  quoteDifference?: string
  feeSourceAmountRaw: string
  feeSourceDecimals: string
  feeBps: string
  networkFee?: string
  networkFeeSymbol?: string
}> {
  const differenceRaw = shieldSameDecimalsQuoteDifferenceRaw(
    review.sourceAmountRaw,
    review.expectedOutputRaw,
    source.decimals === destination.decimals
  )
  const networkFee = review.sourceNetworkFee
  return Object.freeze({
    sourceAddress: review.sourceAddress,
    expectedReceive: formatBaseUnitDecimalAmount(review.expectedOutputRaw, destination.decimals),
    expectedSymbol: destination.symbol,
    feeSourceAmountRaw: review.sourceAmountRaw,
    feeSourceDecimals: String(source.decimals),
    feeBps: String(review.quoteAppFeeBps ?? 0),
    ...(differenceRaw
      ? { quoteDifference: formatBaseUnitDecimalAmount(differenceRaw, source.decimals) }
      : {}),
    ...(networkFee
      ? {
          networkFee: formatBaseUnitDecimalAmount(networkFee.raw, networkFee.decimals),
          networkFeeSymbol: networkFee.symbol
        }
      : {})
  })
}
