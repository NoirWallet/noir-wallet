import { isRheaIntentsRoute } from '@/core/transactions/domain/protocol'
import type { RheaSwapOrderStatusView } from './rhea-swap-model'
import { normalizeOrderStatus, type SwapOrderStatusDataRaw } from './rhea-swap-protocol'

type RheaOrderSettlement = Pick<
  RheaSwapOrderStatusView,
  'status' | 'destinationHash' | 'refundHash'
>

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

export function isRheaTransactionHash(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:0x[0-9a-fA-F]{64}|[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{32,100})$/.test(value)
  )
}

function normalizeRheaTransactionHash(hash: string): string {
  return /^0x[0-9a-fA-F]{64}$/.test(hash) ? hash.toLowerCase() : hash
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
  { router, sourceHash }: { router: string; sourceHash: string }
): RheaOrderSettlement {
  const status = normalizeOrderStatus(observation)
  if (status === 'refunded') {
    const refundHash = isRheaIntentsRoute(router)
      ? readRheaIntentsOriginRefundHash(observation, sourceHash)
      : undefined
    return { status, destinationHash: null, ...(refundHash === undefined ? {} : { refundHash }) }
  }
  return { status, destinationHash: readRheaDestinationHash(observation) ?? null }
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
