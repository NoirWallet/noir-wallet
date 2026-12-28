import type { ExecutionMode } from '@/core/accounts/execution-identity'
import { parseAssetId } from '@/core/chains/registry'
import type { ChainAccountScope } from '@/core/chains/contracts/account'
import type { TransferIntent } from '@/core/chains/contracts/transaction'
import type { TransactionGraph, TransactionId } from '@/core/transactions/domain'
import {
  estimateTransferMaximum,
  type TransferMaximumEstimator,
  type TransferMaximumInput
} from '@/services/send/transfer-maximum'
import type { TransferReview } from './wallet-runtime-client'

export interface TransferScope extends ChainAccountScope {
  readonly mode: ExecutionMode
}

export function scopedTransfer<
  Review extends TransferReview,
  Submission,
  Fee,
  Intent extends { assetId: string } = TransferIntent,
  Options = never
>(
  scope: TransferScope,
  adapter: TransferMaximumEstimator & {
    readonly sendTransaction: (review: TransferReview) => Promise<Submission>
    readonly reject: (id: TransactionId) => Promise<TransactionGraph>
  },
  build: (intent: Intent, options?: Options) => Promise<Review>,
  estimate: (intent: Intent, options?: Options) => Promise<Fee>
) {
  function checkAsset(assetId: string) {
    if (parseAssetId(assetId).chainId !== scope.chainId)
      throw new Error('Transfer asset does not match the selected chain')
  }

  function checkScope({ graph, review }: TransferReview) {
    const { keyDomainId, accountId } = graph.root.scope
    const origins = graph.segments.filter(segment => segment.role === 'origin')
    const origin = origins[0]?.target
    if (
      keyDomainId !== scope.keyDomainId ||
      accountId !== scope.accountId ||
      origins.length !== 1 ||
      origin?.kind !== 'onchain' ||
      origin.chainId !== scope.chainId ||
      review.chainId !== scope.chainId
    ) {
      throw new Error('Transfer review does not match the selected account and chain')
    }
  }

  return Object.freeze({
    kind: 'reviewed' as const,
    async estimateFee(intent: Intent, options?: Options) {
      checkAsset(intent.assetId)
      return estimate(intent, options)
    },
    async estimateMax(input: TransferMaximumInput) {
      checkAsset(input.source.asset.asset.id)
      if (
        input.source.chain.chain.id !== scope.chainId ||
        ('family' in input.source && input.source.family !== input.source.chain.chain.family) ||
        input.source.networkFeeAsset.asset.chainId !== scope.chainId
      )
        throw new Error('Invalid transfer maximum source')
      return estimateTransferMaximum({ ...input, executionMode: scope.mode }, adapter)
    },
    async buildTransaction(intent: Intent, options?: Options) {
      checkAsset(intent.assetId)
      const prepared = await build(intent, options)
      try {
        checkScope(prepared)
      } catch (error) {
        await adapter.reject(prepared.graph.root.id).catch(() => {})
        throw error
      }
      return prepared
    },
    async sendTransaction(review: TransferReview) {
      checkScope(review)
      return adapter.sendTransaction(review)
    },
    reject: adapter.reject
  })
}
