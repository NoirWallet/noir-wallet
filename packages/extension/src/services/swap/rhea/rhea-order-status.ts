import type { TransactionGraph, TransactionSegment } from '@/core/transactions/domain'
import {
  isRheaIntentsRoute,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain/protocol'
import {
  normalizeOrderStatus,
  type OrderStatus,
  type SwapOrderStatusDataRaw
} from './rhea-swap-protocol'
import type { ChainRef } from '@/core/swap/rhea-swap-request'

export interface RheaOrderSettlement {
  readonly status: OrderStatus
  readonly destinationHash: string | null
  readonly refundHash?: string
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function firstChainHash(value: unknown): unknown {
  if (!Array.isArray(value)) return undefined
  for (const entry of value) {
    const candidate = record(entry)?.hash ?? entry
    if (typeof candidate === 'string' && candidate.trim()) return candidate
  }
  return undefined
}

function isRheaTransactionHash(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:0x[0-9a-fA-F]{64}|[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{32,100})$/.test(value)
  )
}

function normalizeRheaTransactionHash(hash: string): string {
  return /^0x[0-9a-fA-F]{64}$/.test(hash) ? hash.toLowerCase() : hash
}

export function isDistinctRheaSettlementHash(
  hash: string | null | undefined,
  sourceHashes: readonly string[]
): hash is string {
  if (!hash) return false
  const candidate = hash.toLowerCase()
  return !sourceHashes.some(source => source.toLowerCase() === candidate)
}

function readRheaIntentsOriginRefundHash(value: unknown, sourceHash: string): string | undefined {
  const response = record(value)
  const data = record(response?.data)
  const quote = record(response?.quoteResponse) ?? record(data?.quoteResponse)
  if (record(quote?.quoteRequest)?.refundType !== 'ORIGIN_CHAIN') return undefined
  const details = record(response?.swapDetails) ?? record(data?.swapDetails)
  const hash = firstChainHash(details?.destinationChainTxHashes)
  if (!isRheaTransactionHash(hash)) return undefined
  const normalized = normalizeRheaTransactionHash(hash)
  if (normalized === normalizeRheaTransactionHash(sourceHash)) return undefined
  return normalized
}

export function readRheaOrderSettlement(
  observation: SwapOrderStatusDataRaw,
  { router, sourceHash, originChain }: { router: string; sourceHash: string; originChain: ChainRef }
): RheaOrderSettlement {
  const status = normalizeOrderStatus(observation)
  if (status === 'refunded') {
    const receiving = record(observation.receiving)
    const chainId = receiving?.chainId
    const hash = receiving?.txHash
    const refundHash =
      (typeof chainId === 'number' || typeof chainId === 'string') &&
      String(chainId) === originChain &&
      isRheaTransactionHash(hash) &&
      isDistinctRheaSettlementHash(hash, [sourceHash])
        ? normalizeRheaTransactionHash(hash)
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

export function readRheaDestinationHash(value: unknown): string | undefined {
  const response = record(value)
  if (!response) return undefined
  const data = record(response.data)
  const details = record(response.swapDetails) ?? record(data?.swapDetails)
  const candidate = [
    response.toHash,
    response.to_hash,
    response.destinationTxHash,
    response.destination_hash,
    data?.toHash,
    data?.to_hash,
    data?.destinationTxHash,
    data?.destination_hash,
    firstChainHash(details?.destinationChainTxHashes)
  ].find(entry => entry !== undefined && entry !== null && entry !== '')
  if (candidate === undefined) return undefined
  if (!isRheaTransactionHash(candidate)) {
    throw new Error('RHEA Swap destination transaction hash is invalid')
  }
  return normalizeRheaTransactionHash(candidate)
}
