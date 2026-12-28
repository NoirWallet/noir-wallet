import type { TransferMaximumInput } from '@/services/send/transfer-maximum-model'
import {
  reviewedTransfer,
  type QuoteDepositInput,
  type ReviewedTransferClient
} from '../wallet-runtime-client'
import { bitcoinWalletClient, type BitcoinWalletClient } from './bitcoin-wallet-client'

function bitcoinOptions(input: Pick<TransferMaximumInput, 'source' | 'feeTier'>) {
  return {
    bitcoinAddressType: input.source.bitcoinAddressType,
    ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier })
  }
}

function assertMode(mode: TransferMaximumInput['executionMode']) {
  if (mode === 'private') throw new Error('Bitcoin quote deposits require a public account')
}

function createBitcoinTransferCapability(client: ReviewedTransferClient<BitcoinWalletClient>) {
  const { probe, ...transfer } = reviewedTransfer(client)
  const reviewFee = (review: Awaited<ReturnType<typeof transfer.buildTransaction>>) => {
    const summary = review.review.summary
    return summary.schema === 'bitcoin.psbt.v1' ? { amountRaw: summary.fields.feeSats } : undefined
  }
  return {
    ...transfer,
    estimateFee: (...args: Parameters<typeof transfer.buildTransaction>) =>
      probe(
        args,
        review => {
          const feeLimit = review.graph.root.intent?.feeLimit
          if (!feeLimit || !/^(?:0|[1-9][0-9]*)$/.test(feeLimit.amountRaw)) {
            throw new Error('Invalid Bitcoin fee estimate')
          }
          return feeLimit.amountRaw
        },
        true
      ),
    reviewFee,
    estimateMaximum: (input: TransferMaximumInput) => {
      assertMode(input.executionMode)
      return probe(
        [{ recipient: input.recipient, amount: { mode: 'max' } }, bitcoinOptions(input)],
        review => {
          const amountRaw = review.graph.root.intent?.primaryAmount?.amountRaw
          const networkFeeRaw = reviewFee(review)?.amountRaw
          if (networkFeeRaw === undefined || amountRaw === undefined || BigInt(amountRaw) <= 0n) {
            throw new Error('The Bitcoin maximum estimate has an invalid signing summary')
          }
          return Object.freeze({
            amountRaw,
            networkFeeRaw,
            networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
            networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
          })
        }
      )
    },
    quote: {
      assertMode,
      buildDeposit: (input: QuoteDepositInput) =>
        transfer.buildTransaction(
          {
            recipient: input.depositAddress,
            amount: { mode: 'exact', valueSats: input.amountRaw }
          },
          {
            ...bitcoinOptions(input),
            nearIntentsBinding: input.nearIntentsBinding,
            rheaSwapBinding: input.rheaSwapBinding
          }
        )
    }
  }
}

export const bitcoinTransferCapability = {
  ...createBitcoinTransferCapability(bitcoinWalletClient),
  withClient: createBitcoinTransferCapability,
  resumeBroadcast: bitcoinWalletClient.resumeTransfer
}
