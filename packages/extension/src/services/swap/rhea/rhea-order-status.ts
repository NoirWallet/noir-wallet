import {
  readRheaDestinationHash,
  readRheaIntentsOriginRefundHash,
  readRheaOriginHash
} from '@/services/clients/crosschain-dex/order-response'
import type { TransactionGraph, TransactionSegment } from '@/core/transactions/domain'
import {
  isRheaIntentsRoute,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain/protocol'
import {
  normalizeOrderStatus,
  type OrderStatus,
  type SwapOrderStatusDataRaw
} from '@/services/clients/crosschain-dex/protocol'
import type { ChainRef } from '@/core/swap/rhea-swap-request'

export interface RheaOrderSettlement {
  readonly status: OrderStatus
  readonly destinationHash: string | null
  readonly refundHash?: string
}

export function isDistinctRheaSettlementHash(
  hash: string | null | undefined,
  sourceHashes: readonly string[]
): hash is string {
  if (!hash) return false
  const candidate = hash.toLowerCase()
  return !sourceHashes.some(source => source.toLowerCase() === candidate)
}

export function readRheaOrderSettlement(
  observation: SwapOrderStatusDataRaw,
  { router, sourceHash, originChain }: { router: string; sourceHash: string; originChain: ChainRef }
): RheaOrderSettlement {
  const status = normalizeOrderStatus(observation)
  if (status === 'refunded') {
    const hash = readRheaOriginHash(observation.receiving, originChain)
    const refundHash =
      hash && isDistinctRheaSettlementHash(hash, [sourceHash])
        ? hash
        : isRheaIntentsRoute(router)
          ? readRheaIntentsOriginRefundHash(observation, sourceHash)
          : undefined
    return { status, destinationHash: null, ...(refundHash === undefined ? {} : { refundHash }) }
  }
  return { status, destinationHash: readRheaDestinationHash(observation) ?? null }
}

export function readReportedRheaOrderSettlement(
  observation: SwapOrderStatusDataRaw,
  order: Parameters<typeof readRheaOrderSettlement>[1]
): RheaOrderSettlement | undefined {
  const usesIntents = isRheaIntentsRoute(order.router)
  if (usesIntents && observation.provider === 'evm_receipt') return undefined
  const settlement = readRheaOrderSettlement(observation, order)
  const { destinationHash } = settlement
  if (
    usesIntents &&
    destinationHash !== null &&
    !isDistinctRheaSettlementHash(destinationHash, [order.sourceHash])
  )
    return undefined
  return settlement
}

export function getRheaOriginSettlement({
  graph,
  binding,
  origins,
  sourceHash,
  isSignedOrder,
  usesIntents
}: {
  graph: TransactionGraph
  binding: RheaSwapTransactionBinding
  origins: readonly TransactionSegment[]
  sourceHash: string | undefined
  isSignedOrder: boolean
  usesIntents: boolean
}): 'settled' | 'pending' | 'observe-order' {
  const origin = origins[0]
  const receipt = origin?.evidence
  const receiptSettlesSwap =
    graph.root.kind === 'swap' &&
    binding.userAction !== 'transfer' &&
    binding.balanceTransfer === undefined &&
    binding.origin.chainId.startsWith('eip155:') &&
    binding.origin.chainId === binding.destination.chainId &&
    binding.origin.assetId !== binding.destination.assetId &&
    binding.sender.toLowerCase() === binding.destination.recipient.toLowerCase() &&
    origins.length === 1 &&
    origin.status === 'final' &&
    !origin.reconfirming &&
    receipt?.blockHash !== undefined &&
    receipt.assetEffects?.source === 'receipt' &&
    receipt.assetEffects.changes.some(
      change => change.direction === 'incoming' && change.assetId === binding.destination.assetId
    ) &&
    !graph.segments.some(
      segment =>
        segment.role === 'destination' &&
        segment.evidence?.transactionHash !== undefined &&
        segment.evidence.transactionHash.toLowerCase() !== sourceHash?.toLowerCase()
    )
  if (receiptSettlesSwap || (!binding.isCrossChain && !isSignedOrder && !usesIntents)) {
    return origins.some(origin => origin.target.kind === 'onchain' && origin.status !== 'final')
      ? 'pending'
      : 'settled'
  }
  return 'observe-order'
}

export function assessRheaOrderDestination({
  binding,
  segments,
  orderStatus,
  sourceHashes,
  usesIntents
}: {
  binding: RheaSwapTransactionBinding
  segments: readonly TransactionSegment[]
  orderStatus: RheaOrderSettlement
  sourceHashes: readonly string[]
  usesIntents: boolean
}) {
  const destination = segments.find(segment => segment.role === 'destination')
  const requiresIndependentDestination = usesIntents && destination?.target.kind === 'onchain'
  const evmDestination =
    destination?.target.kind === 'onchain' && destination.target.chainId.startsWith('eip155:')
  const requiresDestinationReceipt =
    binding.isCrossChain &&
    requiresIndependentDestination &&
    evmDestination &&
    binding.origin.chainId === binding.destination.chainId
  const isIndependentDestinationHash = (hash: string | null | undefined): boolean =>
    isDistinctRheaSettlementHash(hash, sourceHashes) &&
    (!evmDestination || /^0x[0-9a-f]{64}$/i.test(hash))
  const reportedHash = orderStatus.destinationHash
  const destinationHash =
    orderStatus.status === 'refunded' ||
    (requiresIndependentDestination && !isIndependentDestinationHash(reportedHash))
      ? null
      : reportedHash
  const canComplete =
    orderStatus.status === 'completed' &&
    (!requiresIndependentDestination ||
      isIndependentDestinationHash(destination?.evidence?.transactionHash ?? destinationHash)) &&
    (!requiresDestinationReceipt || destination?.status === 'final') &&
    (binding.isCrossChain ||
      !!destinationHash ||
      segments.some(segment => segment.role === 'destination' && segment.evidence?.transactionHash))
  return { destination, destinationHash, requiresDestinationReceipt, canComplete }
}
