import { estimateSolanaFee } from '@/services/send/send-transfer-model'
import {
  balanceMaximum,
  maximumProbeIntent,
  nearIntentsDepositIntent,
  reviewedTransfer,
  type QuoteDepositInput,
  type QuoteMaximumInput,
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
    quote: {
      estimateMaximum: (input: QuoteMaximumInput, availableRaw: bigint) =>
        probe([maximumProbeIntent(input, availableRaw)], review => {
          const feeRaw = reviewFee(review)?.amountRaw
          return balanceMaximum(input, availableRaw, feeRaw, feeRaw)
        }),
      buildDeposit: (input: QuoteDepositInput) =>
        transfer.buildTransaction(nearIntentsDepositIntent(input), {
          nearIntentsBinding: input.nearIntentsBinding
        })
    }
  }
}

export const solanaTransferCapability = {
  ...createSolanaTransferCapability(solanaWalletClient),
  withClient: createSolanaTransferCapability,
  resumeBroadcast: solanaWalletClient.resumeTransfer
}
