import type { ExecutionMode } from '@/core/accounts/execution-identity'
import { parseAssetId } from '@/core/chains/registry'
import type { ChainAccountScope } from '@/core/chains/contracts/account'
import type { TransferIntent } from '@/core/chains/contracts/transaction'
import type { TransactionGraph, TransactionId } from '@/core/transactions/domain'
import {
  estimateTransferMaximum,
  type TransferMaximum,
  type TransferMaximumEstimator,
  type TransferMaximumInput
} from '@/services/send/transfer-maximum'
import type { TransferReview } from './wallet-runtime-client'

export interface TransferScope extends ChainAccountScope {
  readonly mode: ExecutionMode
  readonly privateAddress?: string
}

function checkAsset(scope: TransferScope, assetId: string) {
  if (parseAssetId(assetId).chainId !== scope.chainId)
    throw new Error('Transfer asset does not match the selected chain')
}

interface SubmissionAdapter<Submission> {
  readonly sendTransaction: (review: TransferReview) => Promise<Submission>
  readonly reject: (id: TransactionId) => Promise<TransactionGraph>
}

function checkReviewScope(scope: TransferScope, { graph, review }: TransferReview) {
  const { keyDomainId, accountId } = graph.root.scope
  const origins = graph.segments.filter(segment => segment.role === 'origin')
  const origin = origins[0]?.target
  const sender = graph.root.intent?.sender?.address
  const privateSender =
    !!scope.privateAddress && sender?.toLowerCase() === scope.privateAddress.toLowerCase()
  if (
    privateSender !== (scope.mode === 'private') ||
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

export async function prepareScopedReview<Review extends TransferReview>(
  scope: TransferScope,
  adapter: Pick<SubmissionAdapter<unknown>, 'reject'>,
  prepare: () => Promise<Review>
) {
  const prepared = await prepare()
  try {
    checkReviewScope(scope, prepared)
  } catch (error) {
    await adapter.reject(prepared.graph.root.id).catch(() => {})
    throw error
  }
  return prepared
}

export function scopedReview<
  Review extends TransferReview,
  Submission,
  Intent extends { assetId: string } = TransferIntent,
  Options = never
>(
  scope: TransferScope,
  adapter: SubmissionAdapter<Submission>,
  build: (intent: Intent, options?: Options) => Promise<Review>
) {
  return Object.freeze({
    async buildTransaction(intent: Intent, options?: Options) {
      checkAsset(scope, intent.assetId)
      return prepareScopedReview(scope, adapter, () => build(intent, options))
    },
    async sendTransaction(review: TransferReview) {
      checkReviewScope(scope, review)
      return adapter.sendTransaction(review)
    },
    reject: adapter.reject
  })
}

export function scopedTransfer<
  Review extends TransferReview,
  Submission,
  Fee,
  MaximumInput extends TransferMaximumInput,
  Maximum extends TransferMaximum,
  Intent extends { assetId: string } = TransferIntent,
  Options = never
>(
  scope: TransferScope,
  adapter: SubmissionAdapter<Submission>,
  maximum: TransferMaximumEstimator<MaximumInput, Maximum>,
  build: (intent: Intent, options?: Options) => Promise<Review>,
  estimate: (intent: Intent, options?: Options) => Promise<Fee>
) {
  return Object.freeze({
    kind: 'reviewed' as const,
    ...scopedReview(scope, adapter, build),
    async estimateFee(intent: Intent, options?: Options) {
      checkAsset(scope, intent.assetId)
      return estimate(intent, options)
    },
    async estimateMax(input: MaximumInput) {
      checkAsset(scope, input.source.asset.asset.id)
      if (
        input.source.chain.chain.id !== scope.chainId ||
        ('family' in input.source && input.source.family !== input.source.chain.chain.family) ||
        input.source.networkFeeAsset.asset.chainId !== scope.chainId
      )
        throw new Error('Invalid transfer maximum source')
      return estimateTransferMaximum(input, maximum)
    }
  })
}
