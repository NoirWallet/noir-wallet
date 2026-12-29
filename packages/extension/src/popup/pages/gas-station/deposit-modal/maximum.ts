import type { FeeTier } from '@/config/fee'
import { hasTransparentIncludingUnifiedEncoding } from '@/core/zcash/address'
import { marginalFeeForTier, previewFeeZats } from '@/core/zcash/fee-policy'
import { inflateGasStationFunding } from '@/infrastructure/chains/evm/evm-fee-tier'
import {
  quoteDepositTransferClient,
  type QuoteDepositMaximum,
  type QuoteDepositTransferClient,
  type WalletOwnedQuoteAsset
} from '@/popup/services/quote-deposit-transfer-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import type { DepositAsset } from './deposit-assets'

const RAW_AMOUNT = /^(0|[1-9]\d*)$/
const INSUFFICIENT_NATIVE_DEPOSIT_FEE =
  'Insufficient balance for the deposit amount and network fee'
/** Another implicit account: prepaid Max includes create-account gas that a self-transfer omits. */
const NEAR_IMPLICIT_DEPOSIT_PROBE = '0'.repeat(64)
const NEAR_IMPLICIT_DEPOSIT_PROBE_ALT = 'f'.repeat(64)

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

/** Native NEAR and EVM gas tokens pay the deposit network fee from the same asset. */
export function gasStationDepositPaysFeeFromNativeAsset(
  asset: Pick<DepositAsset, 'chainId' | 'kind' | 'fundingSource'>
): boolean {
  if (asset.fundingSource === 'transparent' || asset.fundingSource === 'shielded') return true
  if (asset.kind !== 'native') return false
  return asset.chainId.startsWith('eip155:') || asset.chainId.startsWith('near:')
}

/**
 * Probe destination for a native Max fill. NEAR 1Click deposits pay implicit
 * create-account gas, so a refund-address self-transfer under-reserves the fee.
 */
export function gasStationNativeDepositMaximumProbeAddress(
  source: Pick<WalletOwnedQuoteAsset, 'family' | 'refundAddress'>,
  depositAddress?: string
): string {
  if (depositAddress) return depositAddress
  if (source.family !== 'near') return source.refundAddress
  const refund = source.refundAddress.toLowerCase()
  return refund === NEAR_IMPLICIT_DEPOSIT_PROBE
    ? NEAR_IMPLICIT_DEPOSIT_PROBE_ALT
    : NEAR_IMPLICIT_DEPOSIT_PROBE
}

/**
 * Spendable native Max for a Gas Station deposit. Probe a destination-priced
 * address until the 1Click deposit address exists; a later prepare still checks
 * that destination.
 */
export async function estimateGasStationNativeDepositMaximum(
  source: WalletOwnedQuoteAsset,
  input: {
    readonly depositAddress?: string
    readonly feeTier?: FeeTier
  } = {},
  client: Pick<QuoteDepositTransferClient, 'estimateMaximum'> = quoteDepositTransferClient
): Promise<string> {
  if (source.family !== 'evm' && source.family !== 'near') {
    throw new Error('Gas Station deposit route is unsupported')
  }
  if (source.asset.asset.kind !== 'native') return source.asset.balance.availableRaw
  const maximum = await client.estimateMaximum({
    source,
    depositAddress: gasStationNativeDepositMaximumProbeAddress(source, input.depositAddress),
    executionMode: 'main',
    ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier })
  })
  return reserveGasStationDepositMaximumRaw(source.asset.balance.availableRaw, maximum)
}

/** Keep 20% extra native gas so a later fee-price move cannot make the Max fill unpayable. */
export function reserveGasStationDepositMaximumRaw(
  availableRaw: string,
  maximum: Pick<QuoteDepositMaximum, 'amountRaw' | 'networkFeeRaw' | 'maximumFeeRaw'>
): string {
  if (!RAW_AMOUNT.test(availableRaw) || !RAW_AMOUNT.test(maximum.amountRaw)) {
    throw new Error(INSUFFICIENT_NATIVE_DEPOSIT_FEE)
  }
  const feeRaw = maximum.maximumFeeRaw ?? maximum.networkFeeRaw
  if (!RAW_AMOUNT.test(feeRaw) || feeRaw === '0') {
    throw new Error(INSUFFICIENT_NATIVE_DEPOSIT_FEE)
  }
  const extraReserveRaw = inflateGasStationFunding(BigInt(feeRaw)) - BigInt(feeRaw)
  const amountRaw = BigInt(maximum.amountRaw) - extraReserveRaw
  if (amountRaw <= 0n || amountRaw > BigInt(availableRaw)) {
    throw new Error(INSUFFICIENT_NATIVE_DEPOSIT_FEE)
  }
  return amountRaw.toString()
}
