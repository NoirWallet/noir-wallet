import type { ActivityItem } from '@/core/activity'
import type { TransactionLifecycleStatus } from '@/core/transactions/domain'
import { buildAccountKey } from '@/core/wallet/account-scope'
import type { TransactionResultData } from '@/core/transactions/transaction-result'
import type { Network, Transaction } from '@/types'
import { getActivityOriginHash, getActivityOriginStatus } from '@/core/swap/transaction-progress'
import { getZcashIntentsOriginStatus } from '@/core/transactions/cross-chain-transaction'

export function resolveScopedReviewDetails(input: {
  readonly data: Extract<TransactionResultData, { type: 'swap' }>
  readonly currentNetwork: Network
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
}) {
  const { data, currentNetwork, effectiveWalletId, effectiveAccountId } = input
  return effectiveWalletId &&
    effectiveAccountId &&
    data.reviewDetails?.accountKey ===
      buildAccountKey(currentNetwork, effectiveWalletId, effectiveAccountId)
    ? data.reviewDetails
    : undefined
}

export function isSwapViewActivityDisabled(
  data: Extract<TransactionResultData, { type: 'swap' }>
): boolean {
  return (
    data.originChain === 'zcash' &&
    Boolean(data.rheaQuoteHandle) &&
    !data.activityTransactionId &&
    !data.zcashTransactionId
  )
}

export function resolveSwapOriginTxHash(input: {
  readonly data: Extract<TransactionResultData, { type: 'swap' }>
  readonly scopedOriginActivity: ActivityItem | null
}): string | undefined {
  return (
    input.data.originTxHash ??
    (input.scopedOriginActivity ? getActivityOriginHash(input.scopedOriginActivity) : undefined)
  )
}

export function resolveSwapOriginStatus(input: {
  readonly swapZcashTransaction: Transaction | undefined
  readonly scopedOriginActivity: ActivityItem | null
}): TransactionLifecycleStatus | undefined {
  const { swapZcashTransaction, scopedOriginActivity } = input
  if (swapZcashTransaction) return getZcashIntentsOriginStatus(swapZcashTransaction)
  if (scopedOriginActivity?.status === 'final') return 'final'
  return scopedOriginActivity ? getActivityOriginStatus(scopedOriginActivity) : undefined
}
