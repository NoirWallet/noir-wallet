import type { TransactionIntentSnapshot } from '@/core/transactions/domain'

export interface TransferIntent {
  readonly assetId: string
  readonly recipient: string
  readonly amountRaw: string
}

export interface TransactionEvidenceAdapter {
  readonly validateTransactionHash: (hash: string) => boolean
  readonly supportsAssetEffects?: boolean
  readonly projectReplacementFees?: (
    source: TransactionIntentSnapshot,
    replacement: TransactionIntentSnapshot
  ) => TransactionIntentSnapshot | undefined
  readonly normalizeHash?: (hash: string) => string
  readonly canRetryBroadcast?: (hash: string, context: 'result' | 'activity') => boolean
}

export interface TransactionAdapter<
  Build extends (...input: never[]) => unknown,
  FeeArgs extends unknown[]
> {
  readonly buildTransaction: Build
  readonly estimateFee: (...input: FeeArgs) => Promise<unknown>
  readonly sendTransaction: (review: Awaited<ReturnType<Build>>) => Promise<unknown>
}
