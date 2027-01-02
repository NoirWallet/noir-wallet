import { NOIR_SWAP_REFERRAL } from '@/config/intents'
import { FetchError, request } from '@/lib/fetch'
import { logger } from '@/lib/logger'
import {
  getRheaSwapMinimumAmountMessage,
  NO_SWAP_ROUTE_NOTICE
} from '@/core/services/rhea-swap/rhea-swap-error'
import { assertMainnetProtocolFeature } from '@/lib/runtime-network'
import type { QuoteParams, QuoteResult } from '@/core/services/intents-api'
import {
  createOneClickQuoteRequest,
  matchesOneClickQuoteViewer,
  requestOneClickQuote
} from './one-click-quote'
import { parseQuoteSuccessResponse } from './one-click-swap-response'

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Fetches cross-chain swap quote from the API
 */
export async function fetchQuote(
  params: QuoteParams,
  endpoint?: { readonly apiUrl?: string; readonly accessToken?: string }
): Promise<QuoteResult> {
  assertMainnetProtocolFeature('Swap')
  try {
    const quoteRequest = createOneClickQuoteRequest({
      originAsset: params.originAsset,
      destinationAsset: params.destinationAsset,
      amount: params.amount,
      refundTo: params.refundTo,
      recipient: params.recipient,
      ...(params.gasDepositsChainFamily
        ? {
            gasDepositsChainFamily: params.gasDepositsChainFamily,
            gasDepositsAddress: params.gasDepositsAddress
          }
        : {}),
      dry: false,
      swapType: params.swapType ?? 'EXACT_INPUT',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'DESTINATION_CHAIN',
      depositType: 'ORIGIN_CHAIN',
      referral: NOIR_SWAP_REFERRAL,
      slippageTolerance: params.slippageTolerance ?? 50
    })
    // A payment is on screen while this waits, and more time hardly improves its price.
    const requestBody =
      params.swapType === 'EXACT_OUTPUT' ? { ...quoteRequest, quoteWaitingTimeMs: 0 } : quoteRequest

    const data = await requestOneClickQuote(
      requestBody,
      (url, init) => request(url, { ...init, timeoutMs: 20_000, maxBytes: 1024 * 1024 }),
      { viewer: params.viewer, signal: params.signal },
      endpoint?.accessToken ?? __RHEA_SWAP_ACCESS_TOKEN__,
      endpoint?.apiUrl
    )

    if (isRecord(data) && data.quote) {
      if (params.validateQuoteRequest) {
        const echoed = data.quoteRequest
        const sameAddress = (left: unknown, right: string) =>
          typeof left === 'string' &&
          (/^0x[0-9a-fA-F]{40}$/.test(right)
            ? left.toLowerCase() === right.toLowerCase()
            : left === right)
        if (
          !isRecord(echoed) ||
          [
            'originAsset',
            'destinationAsset',
            'amount',
            'swapType',
            'refundType',
            'recipientType',
            'depositType'
          ].some(key => echoed[key] !== requestBody[key as keyof typeof requestBody]) ||
          (params.gasDepositsChainFamily !== undefined &&
            (['gasDepositsChainFamily', 'gasDepositsAddress'] as const).some(
              key => echoed[key] !== undefined && echoed[key] !== requestBody[key]
            )) ||
          !sameAddress(echoed.refundTo, requestBody.refundTo) ||
          !sameAddress(echoed.recipient, requestBody.recipient) ||
          !matchesOneClickQuoteViewer(echoed, params.viewer) ||
          Number(echoed.slippageTolerance) !== requestBody.slippageTolerance
        ) {
          throw new Error('Near Intents quote changed its request')
        }
      }
      return parseQuoteSuccessResponse(data)
    }
    throw new Error(
      isRecord(data) && typeof data.message === 'string' ? data.message : 'Missing 1Click quote'
    )
  } catch (error) {
    if (!params.signal?.aborted)
      logger.error('[1Click] Quote request failed', undefined, undefined, error)
    return {
      quoteStatus: 'error',
      message:
        (error instanceof FetchError ? error.userMessage : undefined) ??
        getRheaSwapMinimumAmountMessage(error instanceof Error ? error.message : '') ??
        NO_SWAP_ROUTE_NOTICE
    }
  }
}
