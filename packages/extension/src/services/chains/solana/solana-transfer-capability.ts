import { estimateSolanaFee, matchesSolanaReview } from '@/services/send/send-transfer-model'
import {
  getSolanaSendApprovalError,
  getSolanaSendPrepareError
} from '@/services/send/solana-send-validation'
import { scopedTransfer, type TransferScope } from '../account-transfer'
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
  solanaWalletClient,
  type SolanaTransferReview,
  type SolanaWalletClient
} from './solana-wallet-client'

function createSolanaTransferCapability(client: ReviewedTransferClient<SolanaWalletClient>) {
  const { probe, ...transfer } = reviewedTransfer(client)
  const reviewFee = (review: SolanaTransferReview) => review.graph.root.intent?.feeLimit
  return {
    ...transfer,
    estimateFee: (intent: Parameters<typeof transfer.buildTransaction>[0], chainId: string) =>
      probe([intent], review => ({ fee: estimateSolanaFee(review, chainId), debit: null }), true),
    reviewFee,
    estimateMaximum: (input: TransferMaximumInput, availableRaw: bigint) =>
      probe([maximumProbeIntent(input, availableRaw)], review => {
        const feeRaw = reviewFee(review)?.amountRaw
        return balanceMaximum(input, availableRaw, feeRaw, feeRaw)
      }),
    quote: {
      buildDeposit: (input: QuoteDepositInput) =>
        transfer.buildTransaction(nearIntentsDepositIntent(input), {
          nearIntentsBinding: input.nearIntentsBinding
        })
    }
  }
}

const transfer = createSolanaTransferCapability(solanaWalletClient)

export const solanaTransferCapability = {
  ...transfer,
  standardSend: {
    feeDecimals: 9,
    feeSymbol: 'SOL',
    feeKind: 'exact',
    allowMaximumFallback: true,
    matchesReview: matchesSolanaReview,
    reviewSender: (value: SolanaTransferReview) => value.review.summary.fields.feePayer,
    prepareError: getSolanaSendPrepareError,
    approvalError: getSolanaSendApprovalError
  } as const,
  forAccount: (scope: TransferScope) =>
    scopedTransfer(scope, transfer, transfer.estimateMaximum, transfer.buildTransaction, intent =>
      transfer.estimateFee(intent, scope.chainId)
    ),
  withClient: createSolanaTransferCapability,
  getTransferActivity: solanaWalletClient.getTransferActivity,
  resumeBroadcast: solanaWalletClient.resumeTransfer
}
