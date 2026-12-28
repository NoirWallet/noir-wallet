import { defineChainCapabilities, type TransactionAdapter } from '@/core/chains/chain-adapter'
import type { TransactionGraph, TransactionId } from '@/core/transactions/domain'
import {
  estimateSolanaFee,
  nearTokenRegistrationDepositRaw
} from '@/services/send/send-transfer-model'
import { bitcoinWalletClient } from './bitcoin/bitcoin-wallet-client'
import { evmWalletClient } from './evm/evm-wallet-client'
import { nearWalletClient } from './near/near-wallet-client'
import { solanaWalletClient } from './solana/solana-wallet-client'
import {
  sendTransaction,
  type TransferReview,
  type TransferSubmission
} from './wallet-runtime-client'
import { buildZcashTransaction, sendZcashTransaction } from './zcash/zcash-transfer'
import { zcashWalletRuntimeClient } from './zcash/zcash-wallet-runtime-client'

function reviewedTransfer<
  Build extends unknown[],
  Review extends TransferReview,
  Submission,
  Estimate extends unknown[],
  Fee
>(
  client: {
    readonly prepareTransfer: (...args: Build) => Promise<Review>
    readonly approveTransfer: (id: TransactionId, fingerprint: string) => Promise<Submission>
    readonly rejectTransfer: (id: TransactionId) => Promise<TransactionGraph>
    readonly resumeTransfer: (id: TransactionId) => Promise<TransferSubmission>
  },
  estimateFee: (...args: Estimate) => Promise<Fee>
) {
  return {
    buildTransaction: client.prepareTransfer,
    estimateFee,
    sendTransaction: (review: Review) => sendTransaction(client, review),
    reject: client.rejectTransfer,
    resumeBroadcast: client.resumeTransfer
  } satisfies TransactionAdapter<Build, Review, Estimate, Fee, Submission> & {
    reject: typeof client.rejectTransfer
    resumeBroadcast: typeof client.resumeTransfer
  }
}

async function probeFee<Review extends TransferReview, Fee>(
  pending: Promise<Review>,
  reject: (id: TransactionId) => Promise<TransactionGraph>,
  readFee: (review: Review) => Fee
) {
  const review = await pending
  try {
    return readFee(review)
  } finally {
    await reject(review.graph.root.id).catch(() => {})
  }
}

export const transferAdapters = defineChainCapabilities({
  evm: {
    ...reviewedTransfer(evmWalletClient, evmWalletClient.estimateTransferFee),
    getConfirmationEstimate: evmWalletClient.getConfirmationEstimate,
    getExternalSigningRequest: evmWalletClient.getExternalSigningRequest,
    getNonceRecovery: evmWalletClient.getNonceRecovery,
    prepareNonceRecovery: evmWalletClient.prepareNonceRecovery,
    estimateReplacementFee: evmWalletClient.estimateReplacementFee,
    prepareCancel: evmWalletClient.prepareCancel,
    prepareSpeedUp: evmWalletClient.prepareSpeedUp
  },
  bitcoin: reviewedTransfer(
    bitcoinWalletClient,
    (...args: Parameters<typeof bitcoinWalletClient.prepareTransfer>) =>
      probeFee(
        bitcoinWalletClient.prepareTransfer(...args),
        bitcoinWalletClient.rejectTransfer,
        value => {
          const feeLimit = value.graph.root.intent?.feeLimit
          if (!feeLimit || !/^(?:0|[1-9][0-9]*)$/.test(feeLimit.amountRaw)) {
            throw new Error('Invalid Bitcoin fee estimate')
          }
          return feeLimit.amountRaw
        }
      )
  ),
  solana: reviewedTransfer(
    solanaWalletClient,
    (intent: Parameters<typeof solanaWalletClient.prepareTransfer>[0], chainId: string) =>
      probeFee(
        solanaWalletClient.prepareTransfer(intent),
        solanaWalletClient.rejectTransfer,
        value => ({
          fee: estimateSolanaFee(value, chainId),
          debit: null
        })
      )
  ),
  near: reviewedTransfer(
    nearWalletClient,
    (...args: Parameters<typeof nearWalletClient.prepareTransfer>) =>
      probeFee(
        nearWalletClient.prepareTransfer(...args),
        nearWalletClient.rejectTransfer,
        value => {
          const amountRaw =
            value.graph.root.intent?.networkFee?.amountRaw ?? value.debit.maximumFeeRaw
          const registrationDepositRaw = nearTokenRegistrationDepositRaw(value)
          return {
            fee:
              registrationDepositRaw === null
                ? amountRaw
                : { amountRaw, details: { registrationDepositRaw } },
            debit: value.debit
          }
        }
      )
  ),
  zcash: {
    buildTransaction: buildZcashTransaction,
    estimateFee: zcashWalletRuntimeClient.estimateTransferFee,
    sendTransaction: sendZcashTransaction
  } satisfies TransactionAdapter<
    Parameters<typeof buildZcashTransaction>,
    ReturnType<typeof buildZcashTransaction>,
    Parameters<typeof zcashWalletRuntimeClient.estimateTransferFee>,
    Awaited<ReturnType<typeof zcashWalletRuntimeClient.estimateTransferFee>>,
    Awaited<ReturnType<typeof sendZcashTransaction>>
  >
})
