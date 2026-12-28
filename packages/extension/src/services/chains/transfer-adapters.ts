import { defineChainCapabilities, type TransactionAdapter } from '@/core/chains/chain-adapter'
import {
  estimateSolanaFee,
  nearTokenRegistrationDepositRaw
} from '@/services/send/send-transfer-model'
import { bitcoinWalletClient, type BitcoinWalletClient } from './bitcoin/bitcoin-wallet-client'
import {
  evmWalletClient,
  type EvmWalletClient,
  type EvmTransferReview
} from './evm/evm-wallet-client'
import {
  nearWalletClient,
  type NearWalletClient,
  type NearTransferReview
} from './near/near-wallet-client'
import {
  solanaWalletClient,
  type SolanaWalletClient,
  type SolanaTransferReview
} from './solana/solana-wallet-client'
import { reviewedTransfer } from './wallet-runtime-client'
import { buildZcashTransaction, sendZcashTransaction } from './zcash/zcash-transfer'
import { zcashWalletRuntimeClient } from './zcash/zcash-wallet-runtime-client'

type ReviewedClient<
  Client extends { prepareTransfer: unknown; approveTransfer: unknown; rejectTransfer: unknown }
> = Pick<Client, 'prepareTransfer' | 'approveTransfer' | 'rejectTransfer'>

export interface ReviewedTransferClients {
  readonly evm: ReviewedClient<EvmWalletClient> &
    Pick<EvmWalletClient, 'estimateTransferFee' | 'estimateContractCallFee' | 'prepareContractCall'>
  readonly bitcoin: ReviewedClient<BitcoinWalletClient>
  readonly solana: ReviewedClient<SolanaWalletClient>
  readonly near: ReviewedClient<NearWalletClient>
}

export function evmTransferOperations(
  client: Pick<
    EvmWalletClient,
    'prepareTransfer' | 'estimateTransferFee' | 'estimateContractCallFee' | 'prepareContractCall'
  >
) {
  return {
    buildTransaction: client.prepareTransfer,
    estimateFee: client.estimateTransferFee,
    estimateContractCallFee: client.estimateContractCallFee,
    prepareContractCall: client.prepareContractCall
  }
}

export const reviewedTransferFactories = {
  evm(client: ReviewedTransferClients['evm']) {
    const evm = reviewedTransfer(client)
    return {
      ...evm,
      ...evmTransferOperations(client),
      reviewFee: (review: EvmTransferReview) => {
        const summary = review.review.summary
        if (summary.schema !== 'evm.transaction.v1') return undefined
        const { maximumFeeWei, valueWei } = summary.fields
        return {
          amountRaw: maximumFeeWei,
          requiredNativeRaw: BigInt(valueWei) + BigInt(maximumFeeWei)
        }
      }
    }
  },
  bitcoin(client: ReviewedTransferClients['bitcoin']) {
    const bitcoin = reviewedTransfer(client)
    return {
      ...bitcoin,
      estimateFee: (...args: Parameters<typeof bitcoin.buildTransaction>) =>
        bitcoin.probe(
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
      reviewFee: (review: Awaited<ReturnType<typeof bitcoin.buildTransaction>>) => {
        const summary = review.review.summary
        return summary.schema === 'bitcoin.psbt.v1'
          ? { amountRaw: summary.fields.feeSats }
          : undefined
      }
    }
  },
  solana(client: ReviewedTransferClients['solana']) {
    const solana = reviewedTransfer(client)
    return {
      ...solana,
      estimateFee: (intent: Parameters<typeof solana.buildTransaction>[0], chainId: string) =>
        solana.probe(
          [intent],
          review => ({ fee: estimateSolanaFee(review, chainId), debit: null }),
          true
        ),
      reviewFee: (review: SolanaTransferReview) => review.graph.root.intent?.feeLimit
    }
  },
  near(client: ReviewedTransferClients['near']) {
    const near = reviewedTransfer(client)
    return {
      ...near,
      estimateFee: (...args: Parameters<typeof near.buildTransaction>) =>
        near.probe(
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
      reviewFee: (review: NearTransferReview) => {
        const intent = review.graph.root.intent
        return intent?.networkFee ?? intent?.feeLimit
      }
    }
  }
}

export const transferAdapters = defineChainCapabilities({
  evm: {
    ...reviewedTransferFactories.evm(evmWalletClient),
    getTokenAllowance: evmWalletClient.getTokenAllowance,
    resumeBroadcast: evmWalletClient.resumeTransfer,
    getConfirmationEstimate: evmWalletClient.getConfirmationEstimate,
    getExternalSigningRequest: evmWalletClient.getExternalSigningRequest,
    getNonceRecovery: evmWalletClient.getNonceRecovery,
    prepareNonceRecovery: evmWalletClient.prepareNonceRecovery,
    estimateReplacementFee: evmWalletClient.estimateReplacementFee,
    prepareCancel: evmWalletClient.prepareCancel,
    prepareSpeedUp: evmWalletClient.prepareSpeedUp
  },
  bitcoin: {
    ...reviewedTransferFactories.bitcoin(bitcoinWalletClient),
    resumeBroadcast: bitcoinWalletClient.resumeTransfer
  },
  solana: {
    ...reviewedTransferFactories.solana(solanaWalletClient),
    resumeBroadcast: solanaWalletClient.resumeTransfer
  },
  near: {
    ...reviewedTransferFactories.near(nearWalletClient),
    resumeBroadcast: nearWalletClient.resumeTransfer
  },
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
