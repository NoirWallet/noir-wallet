import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { InsufficientBalanceError } from '@/lib/errors'
import { isSendFamily, type SendFamily } from './send-family'

export interface TransferMaximumSource {
  readonly asset: PortfolioAssetView
  readonly networkFeeAsset: PortfolioAssetView
  readonly chain: PortfolioChainView
}

interface NativeTransferSource extends TransferMaximumSource {
  readonly family: SendFamily
}

export function createNativeTransferSource(input: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly availableRaw: string
}): NativeTransferSource {
  const family = input.chain.chain.family
  if (!isSendFamily(family)) throw new Error('Unsupported transfer source')
  const asset = {
    ...input.asset,
    balance: { ...input.asset.balance, availableRaw: input.availableRaw }
  }
  return {
    family,
    asset,
    networkFeeAsset: asset,
    chain: input.chain
  }
}

export interface TransferMaximumInput {
  readonly source: TransferMaximumSource
  readonly recipient: string
}

export interface TransferMaximum {
  readonly amountRaw: string
  readonly networkFeeRaw: string
  readonly maximumFeeRaw?: string
  readonly networkFeeSymbol: string
  readonly networkFeeDecimals: number
  readonly expiresAt?: number
}

export type TransferMaximumEstimator<
  Input extends TransferMaximumInput,
  Result extends TransferMaximum = TransferMaximum
> = (input: Input, availableRaw: bigint) => Promise<Result>

export function estimateTransferMaximum<
  Input extends TransferMaximumInput,
  Result extends TransferMaximum
>(input: Input, estimate: TransferMaximumEstimator<Input, Result>): Promise<Result> {
  const availableRaw = BigInt(input.source.asset.balance.availableRaw)
  if (availableRaw <= 0n) throw new Error('The source wallet has no available balance')
  return estimate(input, availableRaw)
}

export function maximumProbeIntent(input: TransferMaximumInput, availableRaw: bigint) {
  return {
    assetId: input.source.asset.asset.id,
    recipient: input.recipient,
    amountRaw: input.source.asset.asset.kind === 'native' ? '1' : availableRaw.toString()
  }
}

export function balanceMaximum(
  input: TransferMaximumInput,
  availableRaw: bigint,
  prepaidFeeRaw: string | undefined,
  displayedFeeRaw: string | undefined,
  reserveRaw = 0n
): TransferMaximum {
  if (
    prepaidFeeRaw === undefined ||
    displayedFeeRaw === undefined ||
    !/^(0|[1-9][0-9]*)$/.test(prepaidFeeRaw) ||
    !/^(0|[1-9][0-9]*)$/.test(displayedFeeRaw)
  ) {
    throw new Error('The maximum estimate has no valid network fee')
  }
  const amountRaw =
    input.source.asset.asset.kind === 'native'
      ? availableRaw - BigInt(prepaidFeeRaw) - reserveRaw
      : availableRaw
  if (amountRaw <= 0n)
    throw new InsufficientBalanceError(input.source.networkFeeAsset.metadata.symbol)
  return Object.freeze({
    amountRaw: amountRaw.toString(),
    networkFeeRaw: displayedFeeRaw,
    maximumFeeRaw: prepaidFeeRaw,
    networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
    networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
  })
}
