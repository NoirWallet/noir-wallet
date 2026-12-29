import type { TransferMaximumInput } from '@/services/send/transfer-maximum'
import type { TransferIntent } from '@/core/chains/contracts/transaction'
import { scopedTransfer, type TransferScope } from '../account-transfer'
import type { QuoteDepositInput, QuoteFundingInput } from '@/core/chains/contracts/quote-deposit'
import { reviewedTransfer, type ReviewedTransferClient } from '../wallet-runtime-client'
import type { BitcoinTransferIntent } from '@/core/chains/bitcoin/runtime-contract'
import {
  bitcoinWalletClient,
  type BitcoinWalletClient,
  type BitcoinTransferPrepareOptions
} from './bitcoin-wallet-client'

type BitcoinOptions = Pick<BitcoinTransferPrepareOptions, 'feeTier' | 'bitcoinAddressType'>
type BitcoinMaximumOptions = BitcoinOptions & Required<Pick<BitcoinOptions, 'bitcoinAddressType'>>

function bitcoinOptions(input: Pick<QuoteFundingInput, 'source' | 'feeTier'>) {
  if (input.source.family !== 'bitcoin') throw new Error('Invalid Bitcoin quote source')
  return {
    bitcoinAddressType: input.source.bitcoinAddressType,
    ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier })
  }
}

function assertMode(mode: QuoteFundingInput['executionMode']) {
  if (mode === 'private') throw new Error('Bitcoin quote deposits require a public account')
}

function createBitcoinTransferCapability(client: ReviewedTransferClient<BitcoinWalletClient>) {
  const { probe, ...transfer } = reviewedTransfer(client)
  const reviewFee = (review: Awaited<ReturnType<typeof transfer.buildTransaction>>) => {
    const summary = review.review.summary
    return summary.schema === 'bitcoin.psbt.v1' ? { amountRaw: summary.fields.feeSats } : undefined
  }
  const estimatePaymentMaximum = (input: TransferMaximumInput, options: BitcoinMaximumOptions) =>
    probe([{ recipient: input.recipient, amount: { mode: 'max' } }, options], review => {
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
    })
  return {
    ...transfer,
    estimatePaymentMaximum,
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
    estimateMaximum(input: TransferMaximumInput & Omit<QuoteFundingInput, 'depositAddress'>) {
      return estimatePaymentMaximum(input, bitcoinOptions(input))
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

const transfer = createBitcoinTransferCapability(bitcoinWalletClient)

export const bitcoinTransferCapability = {
  ...transfer,
  forAccount(scope: TransferScope) {
    const payment = (intent: TransferIntent | (BitcoinTransferIntent & { assetId: string })) => {
      if (intent.assetId !== `${scope.chainId}/slip44:0`) throw new Error('Invalid Bitcoin asset')
      if ('amount' in intent) return { recipient: intent.recipient, amount: intent.amount }
      return {
        recipient: intent.recipient,
        amount: { mode: 'exact' as const, valueSats: intent.amountRaw }
      }
    }
    return scopedTransfer(
      scope,
      transfer,
      (input: TransferMaximumInput & BitcoinMaximumOptions) => {
        assertMode(scope.mode)
        const { bitcoinAddressType, feeTier } = input
        return transfer.estimatePaymentMaximum(input, { bitcoinAddressType, feeTier })
      },
      (intent: Parameters<typeof payment>[0], options?: BitcoinOptions) =>
        transfer.buildTransaction(payment(intent), options),
      (intent, options) => transfer.estimateFee(payment(intent), options)
    )
  },
  withClient: createBitcoinTransferCapability,
  getTransferActivity: bitcoinWalletClient.getTransferActivity,
  resumeBroadcast: bitcoinWalletClient.resumeTransfer
}
