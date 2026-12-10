import { isRheaIntentsRoute } from '@/core/transactions/domain/protocol'
import {
  readRheaDestinationHash,
  readRheaOrderSettlement,
  type RheaOrderObservation
} from '@/core/transactions/rhea-swap/rhea-order-status'
import type { RheaSwapApi } from '@/services/clients/crosschain-dex/api'
import type {
  SwapOrderStatusDataRaw,
  SwapReportRequestRaw
} from '@/services/clients/crosschain-dex/protocol'
import type { SwapBuild } from './build'

export function normalizeOrderStatus(raw: SwapOrderStatusDataRaw): RheaOrderObservation['status'] {
  const value = raw.status ?? raw.state
  switch (typeof value === 'string' ? value.trim().toUpperCase() : '') {
    case 'OPEN':
    case 'PRESIGNATUREPENDING':
    case 'PENDING':
    case 'PENDING_DEPOSIT':
    case 'CREATED':
      return 'pending'
    case 'PROCESSING':
    case 'IN_PROGRESS':
    case 'REFUNDING':
      return 'processing'
    case 'FULFILLED':
    case 'SUCCESS':
    case 'COMPLETED':
    case 'FILLED':
      return 'completed'
    case 'CANCELLED':
    case 'CANCELED':
    case 'FAILED':
      return 'failed'
    case 'REFUNDED':
      return 'refunded'
    case 'EXPIRED':
      return 'expired'
    default:
      return 'unknown'
  }
}

export function parseRheaOrderObservation(raw: SwapOrderStatusDataRaw): RheaOrderObservation {
  const sourceReceipt = raw.provider === 'evm_receipt'
  return {
    status: normalizeOrderStatus(raw),
    destinationHash: readRheaDestinationHash(raw) ?? null,
    sourceReceipt
  }
}

interface OrderReference {
  readonly orderId: string | null
  readonly recordId?: string
  readonly router: string
  readonly statusChainId: string | null
  readonly sourceHash: string
}

export async function readCrosschainDexOrder(
  query: RheaSwapApi['getOrderStatusRaw'],
  reference: OrderReference,
  signal?: AbortSignal
): Promise<RheaOrderObservation> {
  const { orderId, recordId, router, statusChainId, sourceHash } = reference
  const intents = isRheaIntentsRoute(router)
  const orderQuery =
    orderId === null
      ? undefined
      : { orderId, router, ...(statusChainId === null ? {} : { chainId: statusChainId }) }
  const recordQuery = recordId === undefined ? undefined : { recordId }
  const primary = intents ? (orderQuery ?? recordQuery) : (recordQuery ?? orderQuery)
  const fallback = primary === orderQuery ? recordQuery : orderQuery
  if (!primary) throw new Error('RHEA Swap has no order status key')

  const read = async (key: NonNullable<typeof primary>) => {
    signal?.throwIfAborted()
    const raw = await query(key, { signal })
    signal?.throwIfAborted()
    const observation = parseRheaOrderObservation(
      intents && raw.provider === 'evm_receipt' ? { provider: raw.provider } : raw
    )
    return { observation, settlement: readRheaOrderSettlement(observation, sourceHash, intents) }
  }
  const first = await read(primary).catch((error: unknown) => {
    if (signal?.aborted || !fallback) throw error
    return undefined
  })
  if (first && first.settlement !== 'source' && (!fallback || first.settlement === 'decisive')) {
    return first.observation
  }
  if (fallback) {
    const second = await read(fallback).catch((error: unknown) => {
      if (signal?.aborted || first?.settlement !== 'incomplete') throw error
      return undefined
    })
    if (
      second &&
      second.settlement !== 'source' &&
      (first?.settlement !== 'incomplete' ||
        (second.observation.status === 'completed' && second.settlement === 'decisive'))
    ) {
      return second.observation
    }
  }
  if (first?.settlement === 'incomplete') return first.observation
  return { status: 'pending', destinationHash: null, sourceReceipt: false }
}

export function createCrosschainDexReport(
  build: SwapBuild,
  reference: Pick<OrderReference, 'sourceHash' | 'orderId'>
): SwapReportRequestRaw {
  const { request, deposit, execution } = build
  if (!request) throw new Error('RHEA Swap build is missing its normalized request')
  const executionDepositAddress =
    'depositAddress' in execution ? execution.depositAddress : undefined
  const depositAddress = deposit?.depositAddress ?? executionDepositAddress ?? ''
  if ('depositAddress' in execution && !depositAddress.trim()) {
    throw new Error('RHEA Swap deposit execution is missing its deposit address')
  }
  return Object.freeze({
    sender: request.sender,
    recipient: request.recipient ?? request.sender,
    from_hash: reference.sourceHash,
    from_token: request.tokenIn,
    to_token: request.tokenOut,
    deposit_address: depositAddress,
    from_chain: request.fromChain,
    to_chain: request.toChain,
    is_cross_chain: build.isCrossChain,
    amount_in: request.amountIn,
    estimated_out: build.estimatedOut,
    router: build.router,
    tx_type: build.isCrossChain ? 'cross-chain' : 'same-chain',
    ...(reference.orderId ? { swapId: reference.orderId } : {})
  })
}
