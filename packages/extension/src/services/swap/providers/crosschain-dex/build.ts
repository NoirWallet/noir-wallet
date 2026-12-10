import {
  amount,
  isRecord,
  optionalText,
  parseSwapBuildExecution,
  readToken,
  record,
  type Quote,
  type SwapBuildDataRaw,
  type SwapBuildRequestRaw,
  type SwapExecution
} from '@/services/clients/crosschain-dex/protocol'
import type { OneClickOrder } from '@/core/transactions/domain/one-click-order'
import {
  isOneClickConfidentialRoute,
  readPublicConfidentialDepositDetails
} from '../one-click/public-confidential-order'

interface DepositInfo extends OneClickOrder {
  orderId?: string
  timeEstimate?: number | string
}

export interface SwapBuild extends Pick<
  Quote,
  'fromChain' | 'toChain' | 'tokenIn' | 'tokenOut' | 'amountIn' | 'estimatedOut' | 'minAmountOut'
> {
  executionId: string
  quoteId?: string
  isCrossChain: boolean
  router: string
  execution: SwapExecution
  order?: { orderId: string; router: string; chainId?: string }
  deposit?: DepositInfo
  request?: SwapBuildRequestRaw
  raw: SwapBuildDataRaw
}

export function normalizeBuild(
  value: unknown,
  executionId: string,
  request: SwapBuildRequestRaw
): SwapBuild {
  const raw = record(value, 'build response')
  const { fromChain, toChain, evm, tokenIn, execution, router, isCrossChain } =
    parseSwapBuildExecution(raw)
  const depositData = isRecord(raw.deposit) ? raw.deposit : undefined
  const depositAddress = optionalText(depositData?.depositAddress)
  const depositOrderId = optionalText(depositData?.orderId, 256)
  const timeEstimate = depositData?.timeEstimate
  const ownerStatus = isOneClickConfidentialRoute(
    request.confidentiality,
    request.referral,
    request.bridge
  )
  const deposit = depositAddress
    ? {
        depositAddress,
        orderId: depositOrderId,
        ...(ownerStatus ? readPublicConfidentialDepositDetails(depositData) : {}),
        ...(typeof timeEstimate === 'string' || typeof timeEstimate === 'number'
          ? { timeEstimate }
          : {})
      }
    : undefined
  const statusRouter =
    optionalText(raw.statusRouter, 128) ??
    (execution.kind === 'evm-signature' ? execution.request.router : router)
  const orderId =
    optionalText(raw.orderId, 256) ??
    depositOrderId ??
    (request.confidentiality === 'basic' && statusRouter.toLowerCase().includes('nearintents')
      ? depositAddress
      : undefined)
  return {
    executionId,
    isCrossChain,
    fromChain,
    toChain,
    tokenIn,
    tokenOut: readToken(raw.tokenOut, toChain),
    amountIn: amount(raw.amountIn, 'build input'),
    estimatedOut: amount(raw.estimatedOut, 'build output'),
    minAmountOut: amount(raw.minAmountOut, 'build minimum output'),
    router,
    execution,
    ...(execution.kind === 'evm-signature' ? { quoteId: execution.request.quoteId } : {}),
    ...(orderId
      ? { order: { orderId, router: statusRouter, ...(evm ? { chainId: fromChain } : {}) } }
      : {}),
    ...(deposit ? { deposit } : {}),
    request,
    raw
  }
}
