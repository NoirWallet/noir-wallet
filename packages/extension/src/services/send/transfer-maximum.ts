import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { transferAdapters } from '@/services/chains/transfer-adapters'
import { isSendFamily, type SendFamily } from './send-family'
import {
  estimateTransferMaximum,
  type TransferMaximumEstimator,
  type TransferMaximumInput,
  type TransferMaximumSource
} from './transfer-maximum-model'

interface NativeTransferSource extends TransferMaximumSource {
  readonly family: SendFamily
}

export function createNativeTransferSource(input: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly availableRaw: string
  readonly bitcoinAddressType?: BitcoinSupportedAddressType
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
    chain: input.chain,
    ...(input.bitcoinAddressType === undefined
      ? {}
      : { bitcoinAddressType: input.bitcoinAddressType })
  }
}

export async function estimateNativeTransferMaximum(
  input: Omit<TransferMaximumInput, 'source' | 'evmTransaction' | 'quotedAmountRaw'> & {
    readonly source: NativeTransferSource
  },
  adapters: Record<SendFamily, TransferMaximumEstimator> = transferAdapters
) {
  const { family, chain } = input.source
  if (family !== chain.chain.family || !isSendFamily(family)) {
    throw new Error('This transfer route is unavailable.')
  }
  const { source, recipient, feeSelection, feeTier, executionMode, stationPaysGas } = input
  return estimateTransferMaximum(
    { source, recipient, feeSelection, feeTier, executionMode, stationPaysGas },
    adapters[family]
  )
}
