import {
  matchesNearReview,
  nearTokenRegistrationDepositRaw
} from '@/services/send/send-transfer-model'
import { getNearSendApprovalError } from '@/services/send/near-send-validation'
import { scopedReview, scopedTransfer, type TransferScope } from '../account-transfer'
import { selectNearQuoteAssetExecution } from '@/core/chains/near/quote-asset-execution'
import {
  balanceMaximum,
  maximumProbeIntent,
  type TransferMaximumInput
} from '@/services/send/transfer-maximum'
import type { QuoteDepositInput } from '@/core/chains/contracts/quote-deposit'
import {
  nearIntentsDepositIntent,
  reviewedTransfer,
  type ReviewedTransferClient
} from '../wallet-runtime-client'
import {
  nearWalletClient,
  type NearPrivateSendIntent,
  type NearTransferReview,
  type NearWalletClient
} from './near-wallet-client'

function createNearTransferCapability(client: ReviewedTransferClient<NearWalletClient>) {
  const { probe, ...transfer } = reviewedTransfer(client)
  const reviewFee = (review: NearTransferReview) => {
    const intent = review.graph.root.intent
    return intent?.networkFee ?? intent?.feeLimit
  }
  return {
    ...transfer,
    estimateFee: (...args: Parameters<typeof transfer.buildTransaction>) =>
      probe(
        args,
        review => {
          const amountRaw =
            review.graph.root.intent?.networkFee?.amountRaw ?? review.debit.maximumFeeRaw
          const registrationDepositRaw = nearTokenRegistrationDepositRaw(review)
          return {
            fee:
              registrationDepositRaw === null
                ? amountRaw
                : { amountRaw, details: { registrationDepositRaw } },
            debit: review.debit
          }
        },
        true
      ),
    reviewFee,
    estimateMaximum: (input: TransferMaximumInput, availableRaw: bigint) => {
      const intent = maximumProbeIntent(input, availableRaw)
      return probe([intent], review => {
        const actions = review.review.summary.fields.actions
        const actionDepositRaw = actions.reduce(
          (total, action) =>
            total + (action.kind === 'function-call' ? BigInt(action.depositYocto) : 0n),
          0n
        )
        const attachedDepositRaw =
          actionDepositRaw > BigInt(intent.amountRaw)
            ? actionDepositRaw - BigInt(intent.amountRaw)
            : 0n
        const feeRaw = review.debit.maximumFeeRaw
        return balanceMaximum(
          input,
          availableRaw,
          feeRaw,
          review.graph.root.intent?.networkFee?.amountRaw ?? feeRaw,
          BigInt(review.debit.storageReserveRaw) + attachedDepositRaw
        )
      })
    },
    quote: {
      selectExecution: selectNearQuoteAssetExecution,
      buildDeposit: (input: QuoteDepositInput) =>
        transfer.buildTransaction(nearIntentsDepositIntent(input), {
          nearIntentsBinding: input.nearIntentsBinding,
          ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
        })
    }
  }
}

const transfer = createNearTransferCapability(nearWalletClient)

export const nearTransferCapability = {
  ...transfer,
  standardSend: {
    feeDecimals: 24,
    feeSymbol: 'NEAR',
    feeKind: 'maximum',
    matchesReview: matchesNearReview,
    registrationDepositRaw: nearTokenRegistrationDepositRaw,
    reviewSender: (value: NearTransferReview) => value.review.summary.fields.signerId,
    approvalError: getNearSendApprovalError
  } as const,
  forAccount: (scope: TransferScope) =>
    scopedTransfer(
      scope,
      transfer,
      transfer.estimateMaximum,
      transfer.buildTransaction,
      transfer.estimateFee
    ),
  forIntent: (scope: TransferScope) =>
    scopedReview(scope, transfer, (intent: NearPrivateSendIntent) => {
      if (intent.source !== 'incognito') throw new Error('Invalid NEAR private send')
      return nearWalletClient.preparePrivateSend(intent)
    }),
  withClient: createNearTransferCapability,
  getTransferActivity: nearWalletClient.getTransferActivity,
  resumeBroadcast: nearWalletClient.resumeTransfer
}
