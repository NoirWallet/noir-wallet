import type { FeeTier } from '@/config/fee'
import { hasTransparentIncludingUnifiedEncoding } from '@/core/zcash/address'
import { marginalFeeForTier, previewFeeZats } from '@/core/zcash/fee-policy'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'

const RAW_AMOUNT = /^(0|[1-9]\d*)$/

export interface GasStationZcashDepositMaximum {
  readonly maxAmountZats: string
  readonly feeZats: string
}

/** Leave a fallback fee so Max can quote before the 1Click deposit address exists. */
export function provisionalGasStationZcashDepositMaximumRaw(
  availableRaw: string,
  feeTier: FeeTier
): string | null {
  if (!RAW_AMOUNT.test(availableRaw) || availableRaw === '0') return null
  const available = BigInt(availableRaw)
  const reserved = BigInt(previewFeeZats(feeTier))
  return available > reserved ? (available - reserved).toString() : null
}

/** Destination-specific ZEC Max for a Gas Station deposit. A balance total is not spendable. */
export async function estimateGasStationZcashDepositMaximum(input: {
  readonly sourceAddress: string
  readonly fundingSource: 'transparent' | 'shielded'
  readonly to: string
  readonly feeTier: FeeTier
}): Promise<GasStationZcashDepositMaximum> {
  const { sourceAddress, fundingSource, to, feeTier } = input
  if (hasTransparentIncludingUnifiedEncoding(to)) {
    const estimate = await zcashWalletRuntimeClient.quoteReceiverTransfer({
      intent: 'payment',
      sourceAddress,
      fundingSource,
      to,
      feeTier
    })
    if (!RAW_AMOUNT.test(estimate.amountZats) || estimate.amountZats === '0') {
      throw new Error('Insufficient ZEC balance for the deposit amount and network fee')
    }
    return { maxAmountZats: estimate.amountZats, feeZats: estimate.feeZats }
  }
  const quote = await zcashWalletRuntimeClient.getFeeQuote()
  const estimate = await zcashWalletRuntimeClient.estimateMaxTransfer({
    to,
    fundingSource,
    feeQuoteId: quote.id,
    marginalFeeZats: marginalFeeForTier(feeTier, quote.standardMarginalFeeZats)
  })
  if (
    estimate.feeQuote.id !== quote.id ||
    estimate.feeQuote.expiresAt <= Date.now() ||
    !RAW_AMOUNT.test(estimate.maxAmountZats)
  )
    throw new Error('Invalid network fee estimate')
  if (estimate.maxAmountZats === '0') {
    throw new Error('Insufficient ZEC balance for the deposit amount and network fee')
  }
  return { maxAmountZats: estimate.maxAmountZats, feeZats: estimate.feeZats }
}
