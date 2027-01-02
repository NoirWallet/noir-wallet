import { isRheaIntentsRoute } from '@/core/transactions/domain/protocol'
import type { RheaSwapCatalogClient } from './rhea-swap-catalog-client'
import { publicConfidentialRefundViewer, type RheaSwapQuoteScope } from './rhea-swap-model'
import {
  readReportedRheaOrderSettlement,
  readRheaOrderSettlement,
  type RheaOrderSettlement
} from './rhea-order-status'
import {
  chooseConfidentialOneClickViewer,
  isOneClickConfidentialRoute,
  readRheaSwapReportRecordId,
  type LoadConfidentialViewerChoice,
  type QuoteRequest,
  type SwapBuild,
  type SwapOrderStatusDataRaw,
  type SwapQuoteDataRaw,
  type SwapReportRequestRaw
} from '@/services/clients/crosschain-dex/protocol'

type OrderStatusClient = Pick<RheaSwapCatalogClient, 'getOrderStatusRaw'> &
  Partial<Pick<RheaSwapCatalogClient, 'getPublicConfidentialTransferStatus'>>

interface OrderReference {
  readonly sourceHash: string
  readonly orderId: string | null
  readonly router: string
  readonly statusChainId: string | null
  readonly recordId?: string
  readonly originChain: QuoteRequest['fromChain']
}

interface OrderContext {
  readonly request: QuoteRequest
  readonly quoteRaw: SwapQuoteDataRaw
  readonly privateSwapScope?: RheaSwapQuoteScope
  readonly readBuild?: () => SwapBuild
}

export async function readRheaSwapOrderStatus(
  client: OrderStatusClient,
  context: OrderContext,
  submission: Omit<OrderReference, 'originChain'>,
  loadViewerChoice: LoadConfidentialViewerChoice | undefined,
  signal?: AbortSignal
): Promise<RheaOrderSettlement> {
  const reference = { ...submission, originChain: context.request.fromChain }
  return isOneClickConfidentialRoute(
    context.request.confidentiality,
    context.request.extensions?.referral,
    context.quoteRaw?.bestQuote.bridge
  )
    ? readRheaOrderSettlement(
        (await readPublicConfidentialObservation(
          client,
          context,
          loadViewerChoice,
          submission.orderId,
          signal
        )) ?? {},
        reference
      )
    : readOrderObservation(client, reference, signal)
}

async function readPublicConfidentialObservation(
  client: OrderStatusClient,
  context: OrderContext,
  loadViewerChoice: LoadConfidentialViewerChoice | undefined,
  orderId: string | null,
  signal?: AbortSignal
): Promise<SwapOrderStatusDataRaw | null> {
  const scope = context.privateSwapScope
  if (!scope || !context.readBuild || !client.getPublicConfidentialTransferStatus) return null
  const order = context.readBuild().deposit
  if (!order || order.depositAddress !== orderId) return null
  const fallback =
    order.viewer ??
    publicConfidentialRefundViewer(
      context.request.fromChain,
      context.request.sender,
      context.privateSwapScope?.purpose
    )
  if (!fallback) return null
  const choice = await loadViewerChoice?.({
    walletId: scope.walletId,
    accountId: scope.accountId,
    nearAccountId: fallback.chainFamily === 'near' ? fallback.walletAddress : null
  }).catch(() => null)
  const viewer = chooseConfidentialOneClickViewer(fallback, choice)
  if (!viewer) return { status: 'FAILED', code: 'unsupported_wallet_type' }
  const { depositAddress, depositMemo } = order
  return client.getPublicConfidentialTransferStatus(
    { depositAddress, ...(depositMemo === undefined ? {} : { depositMemo }), viewer },
    { walletId: scope.walletId, accountId: scope.accountId },
    signal
  )
}

async function readOrderObservation(
  client: Pick<RheaSwapCatalogClient, 'getOrderStatusRaw'>,
  submission: OrderReference,
  signal?: AbortSignal
): Promise<RheaOrderSettlement> {
  const { orderId, recordId, router, statusChainId } = submission
  const intents = isRheaIntentsRoute(router)
  const orderQuery =
    orderId === null
      ? undefined
      : { orderId, router, ...(statusChainId === null ? {} : { chainId: statusChainId }) }
  let incompleteOrder: RheaOrderSettlement | undefined
  if (orderQuery && (intents || recordId === undefined)) {
    try {
      const observation = readReportedRheaOrderSettlement(
        await client.getOrderStatusRaw(orderQuery, { signal }),
        submission
      )
      if (observation) {
        const { status, destinationHash } = observation
        if (
          !intents ||
          recordId === undefined ||
          status === 'failed' ||
          status === 'refunded' ||
          status === 'expired' ||
          (status === 'completed' && destinationHash)
        ) {
          return observation
        }
        incompleteOrder = observation
      }
    } catch (error) {
      if (signal?.aborted || recordId === undefined) throw error
      console.error(error)
    }
  }
  if (recordId !== undefined) {
    try {
      const observation = readReportedRheaOrderSettlement(
        await client.getOrderStatusRaw({ recordId }, { signal }),
        submission
      )
      if (
        observation &&
        (!incompleteOrder ||
          observation.status === 'refunded' ||
          (observation.status === 'completed' && observation.destinationHash))
      ) {
        return observation
      }
    } catch (error) {
      if (signal?.aborted || !incompleteOrder) throw error
      console.error(error)
    }
  }
  if (incompleteOrder) return incompleteOrder
  if (orderQuery === undefined && recordId === undefined) {
    throw new Error('RHEA Swap has no order status key')
  }
  return { status: 'pending', destinationHash: null }
}

export function createRheaSwapReportRequest(
  build: SwapBuild,
  reference: { readonly sourceHash: string; readonly orderId: string | null }
): SwapReportRequestRaw {
  if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
  const executionDepositAddress =
    'depositAddress' in build.execution ? build.execution.depositAddress : undefined
  const depositAddress = build.deposit?.depositAddress ?? executionDepositAddress ?? ''
  if ('depositAddress' in build.execution && !depositAddress.trim()) {
    throw new Error('RHEA Swap deposit execution is missing its deposit address')
  }
  return Object.freeze({
    sender: build.request.sender,
    recipient: build.request.recipient ?? build.request.sender,
    from_hash: reference.sourceHash,
    from_token: build.request.tokenIn,
    to_token: build.request.tokenOut,
    deposit_address: depositAddress,
    from_chain: build.request.fromChain,
    to_chain: build.request.toChain,
    is_cross_chain: build.isCrossChain,
    amount_in: build.request.amountIn,
    estimated_out: build.estimatedOut,
    router: build.router,
    tx_type: build.isCrossChain ? 'cross-chain' : 'same-chain',
    ...(reference.orderId ? { swapId: reference.orderId } : {})
  })
}

export async function reportRheaSwapOrder(
  client: Pick<RheaSwapCatalogClient, 'reportRaw'>,
  confidentiality: QuoteRequest['confidentiality'],
  reportRequest: SwapReportRequestRaw,
  scope?: RheaSwapQuoteScope,
  signal?: AbortSignal
): Promise<ReturnType<typeof readRheaSwapReportRecordId>> {
  if (confidentiality === 'basic') return undefined
  const result = await client.reportRaw(reportRequest, { signal, scope })
  return readRheaSwapReportRecordId(result?.id)
}
