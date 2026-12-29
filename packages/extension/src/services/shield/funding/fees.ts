import type { ChainId } from '@/core/chains/domain'
import { parseChainId, type AssetRegistry } from '@/core/chains/registry'
import { estimateEvmTransferFee, type EvmTransactionRpc } from '@/infrastructure/chains/evm'
import type { NearConfidentialDepositDebit } from '@/infrastructure/chains/near'
import type { ConfidentialFundingReview, ConfidentialQuote } from './model'
import { quoteDeadline } from './quotes'
import type { PrepareConfidentialFundingInput } from './route'

export type FundingNetworkFee = NonNullable<ConfidentialFundingReview['sourceNetworkFee']> &
  Partial<NonNullable<ConfidentialFundingReview['sourceEvmFee']>> & {
    readonly tierMaximumFeeWei?: Partial<Record<'low' | 'standard' | 'fast', string>>
    readonly l1FeeWei?: string
  }

type NearFeeInput = {
  chainId: string
  assetId: string
  recipient: string
  amountRaw: string
  originAssetId: string
  sourceDomain: 'public' | 'private'
}

type FundingFeePorts = {
  assets: AssetRegistry
  now: () => number
  getQuote: () => Promise<ConfidentialQuote>
  getEvmRpc: () => EvmTransactionRpc
  chainAccount: Parameters<typeof estimateEvmTransferFee>[0]['chainAccount']
  privateExecutionAccount: () => NonNullable<
    Parameters<typeof estimateEvmTransferFee>[0]['executionAccount']
  >
  estimateNearFee?: (
    input: NearFeeInput
  ) => Promise<
    Pick<
      NearConfidentialDepositDebit,
      'maximumFeeYocto' | 'storageReserveYocto' | 'attachedDepositsYocto' | 'storageFeeYocto'
    >
  >
  assertCurrentAccount: () => Promise<void>
}

export async function previewFundingNetworkFee(
  input: PrepareConfidentialFundingInput,
  chainId: ChainId,
  ports: FundingFeePorts
): Promise<FundingNetworkFee | null> {
  if (input.sourceDomain === 'shield') return null
  if (parseChainId(input.source.chainId).namespace === 'near') {
    return input.operation === 'cluster' ||
      input.operation === 'deposit' ||
      input.operation === 'withdraw' ||
      input.operation === 'swap'
      ? previewNearFundingNetworkFee(input, ports)
      : null
  }
  if (!chainId.startsWith('eip155:')) return null
  const feeAsset = ports.assets.list(chainId).find(entry => entry.asset.kind === 'native')
  if (!feeAsset) return null
  try {
    const rpc = ports.getEvmRpc()
    if (input.operation !== 'cluster' && input.operation !== 'deposit') return null
    const quote = await ports.getQuote()
    const depositAddress = quote.quote.depositAddress
    const fee = await estimateEvmTransferFee({
      chainId,
      chainAccount: ports.chainAccount,
      ...(input.sourceDomain === 'private'
        ? {
            executionAccount: ports.privateExecutionAccount()
          }
        : {}),
      assets: ports.assets,
      intent: {
        assetId: input.source.assetId,
        recipient: depositAddress,
        amountRaw: input.source.amountRaw
      },
      rpc,
      ...(input.feeSelection ? { feeSelection: input.feeSelection } : { feeTier: input.feeTier }),
      ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
    })
    await ports.assertCurrentAccount()
    if (quoteDeadline(quote) <= ports.now()) return null
    return Object.freeze({
      raw: fee.maximumFeeWei,
      symbol: feeAsset.metadata.symbol,
      decimals: feeAsset.metadata.decimals,
      gasLimit: fee.gasLimit,
      maxFeePerGasWei: fee.maxFeePerGasWei,
      maxPriorityFeePerGasWei: fee.maxPriorityFeePerGasWei,
      ...(fee.gasPriceWei ? { gasPriceWei: fee.gasPriceWei } : {}),
      transactionType: fee.transactionType ?? 'eip1559',
      ...(fee.tierMaximumFeeWei ? { tierMaximumFeeWei: fee.tierMaximumFeeWei } : {}),
      ...(fee.l1FeeWei ? { l1FeeWei: fee.l1FeeWei } : {})
    })
  } catch {
    return null
  }
}

async function previewNearFundingNetworkFee(
  input: PrepareConfidentialFundingInput,
  ports: FundingFeePorts
): Promise<NonNullable<ConfidentialFundingReview['sourceNetworkFee']> | null> {
  if (!ports.estimateNearFee) return null
  if (input.sourceDomain !== 'public' && input.sourceDomain !== 'private') return null
  const feeAsset = ports.assets
    .list(parseChainId(input.source.chainId).id)
    .find(entry => entry.asset.kind === 'native')
  if (!feeAsset) return null
  try {
    const quote = await ports.getQuote()
    const debit = await ports.estimateNearFee({
      chainId: input.source.chainId,
      assetId: input.source.assetId,
      recipient: quote.quote.depositAddress,
      amountRaw: input.source.amountRaw,
      originAssetId: input.source.protocolAssetId,
      sourceDomain: input.sourceDomain
    })
    await ports.assertCurrentAccount()
    if (
      !/^(?:0|[1-9][0-9]*)$/.test(debit.maximumFeeYocto) ||
      !/^(?:0|[1-9][0-9]*)$/.test(debit.storageReserveYocto) ||
      !/^(?:0|[1-9][0-9]*)$/.test(debit.attachedDepositsYocto) ||
      quoteDeadline(quote) <= ports.now()
    ) {
      return null
    }
    return Object.freeze({
      raw: debit.maximumFeeYocto,
      symbol: feeAsset.metadata.symbol,
      decimals: feeAsset.metadata.decimals,
      storageReserveRaw: debit.storageReserveYocto,
      attachedDepositsRaw: debit.attachedDepositsYocto,
      ...(typeof debit.storageFeeYocto === 'string' &&
      /^(?:0|[1-9][0-9]*)$/.test(debit.storageFeeYocto)
        ? { storageFeeRaw: debit.storageFeeYocto }
        : {})
    })
  } catch {
    return null
  }
}
