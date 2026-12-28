import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeEstimate } from '@/infrastructure/chains/evm'
import { InsufficientBalanceError } from '@/lib/errors'

export interface TransferMaximumSource {
  readonly asset: PortfolioAssetView
  readonly networkFeeAsset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly bitcoinAddressType?: BitcoinSupportedAddressType
}

export interface TransferMaximumInput {
  readonly source: TransferMaximumSource
  readonly recipient: string
  readonly feeSelection?: EvmFeeSelection
  readonly feeTier?: NetworkFeeTier
  readonly executionMode?: 'main' | 'private'
  readonly stationPaysGas?: boolean
  readonly evmTransaction?: {
    readonly chainId: number
    readonly to: string
    readonly data: string
    readonly value: string
  }
  readonly quotedAmountRaw?: string
}

export interface TransferMaximum {
  readonly amountRaw: string
  readonly networkFeeRaw: string
  readonly networkFeeSymbol: string
  readonly networkFeeDecimals: number
  readonly expiresAt?: number
  readonly evmFeeEstimate?: EvmFeeEstimate
}

export interface TransferMaximumEstimator {
  readonly estimateMaximum: (
    input: TransferMaximumInput,
    availableRaw: bigint
  ) => Promise<TransferMaximum>
}

export function estimateTransferMaximum(
  input: TransferMaximumInput,
  adapter: TransferMaximumEstimator
): Promise<TransferMaximum> {
  const availableRaw = BigInt(input.source.asset.balance.availableRaw)
  if (availableRaw <= 0n) throw new Error('The source wallet has no available balance')
  return adapter.estimateMaximum(input, availableRaw)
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
    networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
    networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
  })
}
