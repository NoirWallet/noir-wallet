import type { Network, Transaction } from '@/types'
import type { ActivityItem } from '@/core/activity'
import { getZcashChainId } from '@/core/chains/registry'
import { ZCASH_CONFIRMATIONS } from '@/config/wallet'
import { getCrossChainCompletionStatus } from '@/core/transactions/cross-chain-transaction'
import type { TransactionResultData } from '@/core/transactions/transaction-result'
import type {
  TransactionLifecycleStatus,
  TransactionSegmentEvidence,
  TransactionSegmentRole
} from '@/core/transactions/domain'

export type SwapStatusType =
  | 'KNOWN_DEPOSIT_TX'
  | 'PENDING_DEPOSIT'
  | 'INCOMPLETE_DEPOSIT'
  | 'PROCESSING'
  | 'SUCCESS'
  | 'REFUNDED'
  | 'FAILED'

export interface SwapStatus {
  status: SwapStatusType
  swapDetails?: {
    amountOutFormatted?: string
    originChainTxHashes?: Array<{ hash: string; explorerUrl?: string }>
    destinationChainTxHashes?: Array<{ hash: string; explorerUrl?: string }>
    refundChainTxHashes?: Array<{ hash: string; explorerUrl?: string }>
  }
  originAsset?: string
  destinationAsset?: string
}

type ProgressSegment = Readonly<{
  role: TransactionSegmentRole
  status: TransactionLifecycleStatus
  evidence?: TransactionSegmentEvidence
}>
type TransactionHashes = NonNullable<SwapStatus['swapDetails']>['originChainTxHashes']

export function getZcashRheaSwapProgress(
  transaction: Transaction | undefined,
  quoteHandle: string | undefined,
  current: SwapStatus | null
): SwapStatus | null {
  const binding = transaction?.quoteBinding
  if (
    !quoteHandle ||
    transaction?.type !== 'swap' ||
    binding?.provider !== 'rhea-cross-chain-dex' ||
    binding.quoteHandle !== quoteHandle
  )
    return null

  return getRecordedSwapProgress(transaction, current)
}

function mergeHashes(current: TransactionHashes, incoming: TransactionHashes): TransactionHashes {
  if (!current && !incoming) return undefined
  const hashes = new Map<string, NonNullable<TransactionHashes>[number]>()
  for (const value of [...(current ?? []), ...(incoming ?? [])]) {
    hashes.set(value.hash, { ...hashes.get(value.hash), ...value })
  }
  return [...hashes.values()]
}

export function mergeSwapProgressStatus(
  current: SwapStatus | null,
  incoming: SwapStatus
): SwapStatus {
  const terminal =
    current?.status === 'SUCCESS' || current?.status === 'FAILED' || current?.status === 'REFUNDED'
  const status = terminal ? current.status : incoming.status
  const {
    originChainTxHashes: currentOrigin,
    destinationChainTxHashes: currentDestination,
    refundChainTxHashes: currentRefund,
    ...currentDetails
  } = current?.swapDetails ?? {}
  const {
    originChainTxHashes: incomingOrigin,
    destinationChainTxHashes: incomingDestination,
    refundChainTxHashes: incomingRefund,
    ...incomingDetails
  } = incoming.swapDetails ?? {}
  const originChainTxHashes = mergeHashes(currentOrigin, incomingOrigin)
  const refundChainTxHashes =
    status === 'REFUNDED'
      ? mergeHashes(currentRefund, incoming.status === 'REFUNDED' ? incomingRefund : undefined)
      : undefined
  const destinationChainTxHashes =
    status === 'REFUNDED'
      ? undefined
      : mergeHashes(
          currentDestination,
          incoming.status === 'REFUNDED' ? undefined : incomingDestination
        )
  const swapDetails = {
    ...currentDetails,
    ...incomingDetails,
    ...(originChainTxHashes === undefined ? {} : { originChainTxHashes }),
    ...(refundChainTxHashes === undefined ? {} : { refundChainTxHashes }),
    ...(destinationChainTxHashes === undefined ? {} : { destinationChainTxHashes })
  }
  const merged: SwapStatus = {
    ...current,
    ...incoming,
    status,
    ...(current?.swapDetails || incoming.swapDetails ? { swapDetails } : {})
  }
  return current && JSON.stringify(merged) === JSON.stringify(current) ? current : merged
}

/** Recover progress and transaction links from persisted graph evidence. */
export function getRheaSwapProgressStatus(
  segments: readonly ProgressSegment[],
  base: SwapStatus
): SwapStatus {
  const relay = segments.find(segment => segment.role === 'relay')
  const destination = segments.find(segment => segment.role === 'destination')
  const refunded = segments.some(segment => segment.role === 'refund' && segment.status === 'final')
  const status = refunded
    ? 'REFUNDED'
    : relay?.status === 'failed' || destination?.status === 'failed'
      ? 'FAILED'
      : relay?.status === 'final' && destination?.status === 'final'
        ? 'SUCCESS'
        : relay?.status === 'confirming'
          ? 'PROCESSING'
          : base.status
  const readHashes = (role: TransactionSegmentRole) =>
    segments
      .filter(segment => segment.role === role && segment.evidence?.transactionHash)
      .map(segment => ({ hash: segment.evidence!.transactionHash! }))
  return mergeSwapProgressStatus(
    { ...base, status },
    {
      ...base,
      status,
      swapDetails: {
        ...base.swapDetails,
        originChainTxHashes: readHashes('origin'),
        destinationChainTxHashes: status === 'REFUNDED' ? undefined : readHashes('destination'),
        ...(refunded ? { refundChainTxHashes: readHashes('refund') } : {})
      }
    }
  )
}

function getRecordedSwapProgress(transaction: Transaction, current: SwapStatus | null): SwapStatus {
  let status: SwapStatusType = current?.status ?? 'PENDING_DEPOSIT'
  if (transaction.status === 'success' || transaction.status === 'relay_confirmed') {
    status = 'SUCCESS'
  } else if (transaction.status === 'failed') {
    status = transaction.memo === 'Refunded' ? 'REFUNDED' : 'FAILED'
  } else if (status === 'SUCCESS') {
    status = 'PROCESSING'
  }
  const progress = mergeSwapProgressStatus(current && { ...current, status }, { status })
  return withRecordedDestination(progress, transaction.destinationTxHash)
}

function withRecordedDestination(progress: SwapStatus, hash?: string): SwapStatus {
  if (!hash || progress.status === 'REFUNDED') return progress
  const recorded = progress.swapDetails?.destinationChainTxHashes?.find(
    entry => entry.hash === hash
  )
  return {
    ...progress,
    swapDetails: { ...progress.swapDetails, destinationChainTxHashes: [recorded ?? { hash }] }
  }
}

type SwapResult = Extract<TransactionResultData, { type: 'swap' }>

export function findSwapTransaction(
  data: SwapResult,
  network: Network,
  records: readonly Transaction[]
) {
  const id = data.zcashTransactionId ?? data.activityTransactionId
  const handle = data.nativeIntentsQuoteHandle ?? data.rheaQuoteHandle
  if (!id && !handle && !data.depositAddress) return undefined
  return records.find(record => {
    if (record.network !== network || record.type !== 'swap') return false
    if (id && record.id !== id) return false
    if (handle && record.quoteBinding?.quoteHandle !== handle) return false
    if (data.nativeIntentsQuoteHandle && record.quoteBinding?.provider !== 'near-intents')
      return false
    if (data.rheaQuoteHandle && record.quoteBinding?.provider !== 'rhea-cross-chain-dex')
      return false
    const deposit = record.depositAddress ?? record.quoteBinding?.depositAddress
    return !data.depositAddress || data.depositAddress === deposit
  })
}

export function getSwapResultProgress(
  data: SwapResult,
  network: Network,
  activity: ActivityItem | null,
  transaction?: Transaction
) {
  const reported = data.status
  const base: SwapStatus = reported ?? { status: 'PENDING_DEPOSIT' }
  const record = transaction && findSwapTransaction(data, network, [transaction])
  const destination = activity?.segments.find(segment => segment.role === 'destination')
  const relay = activity?.segments.find(segment => segment.role === 'relay')
  const binding = record?.quoteBinding
  const internalDestination = destination
    ? destination.target.kind === 'protocol'
    : binding?.recipientType === 'CONFIDENTIAL_INTENTS' ||
      (binding?.recipientType === undefined && data.nativeIntentsInternalDestination === true)
  const nativeDestination = destination
    ? destination.target.kind === 'onchain' &&
      destination.target.chainId === getZcashChainId(network)
    : !internalDestination &&
      getCrossChainCompletionStatus('swap', {
        destinationAsset:
          binding?.destinationAsset ?? reported?.destinationAsset ?? data.destinationAsset,
        destinationChain: binding?.destinationChain ?? data.destinationChain,
        recipientType: binding?.recipientType
      }) === 'relay_confirmed'
  let status = reported
  let waiting = false
  let confirmations: number | undefined
  const activityTerminal = activity?.status === 'final' || activity?.status === 'failed'
  if (data.confidentialFunding) {
    status = data.confidentialFunding.phase === 'ready' ? { ...base, status: 'SUCCESS' } : reported
  } else if (record && !activityTerminal && (!activity || activity.source === 'zcash-v1')) {
    status = getRecordedSwapProgress(record, reported)
    waiting =
      nativeDestination &&
      (record.status === 'relay_confirmed' ||
        (record.status === 'confirming' && !!record.destinationTxHash))
    if (waiting) {
      confirmations = record.destinationTxHash ? record.confirmations : undefined
      status = { ...status, status: 'SUCCESS' }
    }
  } else if (activity && (relay || destination || activityTerminal)) {
    status = getRheaSwapProgressStatus(activity.segments, base)
    if (nativeDestination) {
      status = withRecordedDestination(status, destination?.evidence?.transactionHash)
    }
    if (activity.status === 'final') {
      status = { ...status, status: 'SUCCESS' }
    } else if (activity.status === 'failed') {
      status = {
        ...status,
        status: status.status === 'REFUNDED' || record?.memo === 'Refunded' ? 'REFUNDED' : 'FAILED'
      }
    } else if (relay?.status === 'final' && nativeDestination && destination?.status !== 'failed') {
      waiting = true
      status = { ...status, status: 'SUCCESS' }
      confirmations = destination?.evidence?.confirmations
    } else if (status.status === 'SUCCESS') {
      status = { ...status, status: 'PROCESSING' }
    }
  } else if (
    reported?.status === 'SUCCESS' &&
    (data.activityTransactionId ||
      data.zcashTransactionId ||
      data.nativeIntentsQuoteHandle ||
      data.rheaQuoteHandle)
  ) {
    status = { ...base, status: 'PROCESSING' }
  } else if (reported?.status === 'SUCCESS') {
    waiting = nativeDestination
  }
  const settled = data.confidentialFunding
    ? data.confidentialFunding.phase === 'ready'
    : status?.status === 'SUCCESS' && !waiting
  return {
    swapStatus: status,
    internalDestination,
    providerSettlesDestination: !waiting,
    waiting,
    terminal: settled || status?.status === 'FAILED' || status?.status === 'REFUNDED',
    destinationConfirmations:
      confirmations != null && confirmations < ZCASH_CONFIRMATIONS ? confirmations : null,
    settled
  }
}
