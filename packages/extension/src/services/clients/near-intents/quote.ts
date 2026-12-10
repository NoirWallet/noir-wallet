import {
  FetchHttpError,
  FetchTimeoutError,
  FetchResponseTooLargeError,
  fetchWithTimeout
} from '@/lib/fetch-utils'
import { assertMainnetProtocolFeature } from '@/lib/runtime-network'
import { isNymTunnelError } from '@/core/nym/private-fetch-relay'
import { NYM_BROADCAST_UNAVAILABLE_MESSAGE } from '@/core/zcash/wallet-rpc-errors'
import type {
  NearIntentsViewer,
  QuoteParams,
  QuoteResult
} from '@/services/clients/near-intents/types'
import { postQuote } from '@/services/clients/near-intents/api'
import { parseNearIntentsDepositMemo } from '@/services/clients/near-intents/order'
import {
  NOIR_SWAP_APP_FEES,
  NOIR_SWAP_REFERRAL,
  ONE_CLICK_API_URL
} from '@/services/clients/near-intents/constants'
import type { NearIntentsQuoteOptions, NearIntentsQuoteRequest } from './types/near-intents'
import { readNearIntentsQuoteString, readNearIntentsRawAmount } from './fields'

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function createNearIntentsQuoteRequest(
  input: Omit<NearIntentsQuoteRequest, 'deadline' | 'quoteWaitingTimeMs'>
): NearIntentsQuoteRequest {
  return {
    ...input,
    deadline: new Date(Date.now() + 60 * 60_000).toISOString(),
    quoteWaitingTimeMs: input.confidentiality === 'basic' ? 0 : 3_000
  }
}

export function requestNearIntentsQuote<Result>(
  endpoint: string,
  quote: NearIntentsQuoteRequest,
  request: (url: string, init: RequestInit) => Promise<Result>,
  options: NearIntentsQuoteOptions
): Promise<Result> {
  const viewer = quote.dry ? null : options.viewer
  if (viewer === undefined) throw new Error('Near Intents quote owner must be specified')
  return postQuote(
    endpoint,
    { ...quote, user: viewer?.walletAddress, userChainFamily: viewer?.chainFamily },
    request,
    options.signal
  )
}

export function matchesNearIntentsQuoteViewer(
  echoed: Readonly<Record<string, unknown>>,
  viewer: NearIntentsViewer | null
): boolean {
  const { user, userChainFamily } = echoed
  return (
    (user === undefined ||
      (typeof user === 'string' &&
        (viewer?.chainFamily === 'evm'
          ? user.toLowerCase() === viewer.walletAddress.toLowerCase()
          : user === viewer?.walletAddress))) &&
    (userChainFamily === undefined || userChainFamily === viewer?.chainFamily)
  )
}

export function parseQuoteSuccessResponse(value: unknown): QuoteResult {
  if (!isRecord(value) || !isRecord(value.quote)) {
    throw new Error('Invalid Near Intents quote response')
  }
  const quote = value.quote
  const deadline = readNearIntentsQuoteString(quote.deadline, 'deadline')
  const depositMemo =
    quote.depositMemo == null || quote.depositMemo === ''
      ? undefined
      : parseNearIntentsDepositMemo(quote.depositMemo, 'Near Intents deposit memo')
  if (!Number.isSafeInteger(Date.parse(deadline))) {
    throw new Error('Invalid Near Intents deadline')
  }
  const parsed = Object.freeze({
    amountIn: readNearIntentsRawAmount(quote.amountIn, 'input amount'),
    amountOut: readNearIntentsRawAmount(quote.amountOut, 'output amount'),
    minAmountOut: readNearIntentsRawAmount(quote.minAmountOut, 'minimum output amount'),
    amountInFormatted: readNearIntentsQuoteString(
      quote.amountInFormatted,
      'formatted input amount'
    ),
    amountOutFormatted: readNearIntentsQuoteString(
      quote.amountOutFormatted,
      'formatted output amount'
    ),
    ...(quote.amountInUsd === undefined
      ? {}
      : { amountInUsd: readNearIntentsQuoteString(quote.amountInUsd, 'input USD amount') }),
    ...(quote.amountOutUsd === undefined
      ? {}
      : { amountOutUsd: readNearIntentsQuoteString(quote.amountOutUsd, 'output USD amount') }),
    depositAddress: readNearIntentsQuoteString(quote.depositAddress, 'deposit address'),
    ...(depositMemo ? { depositMemo } : {}),
    deadline
  })
  if (BigInt(parsed.minAmountOut) > BigInt(parsed.amountOut)) {
    throw new Error('Near Intents minimum output exceeds its expected output')
  }
  return Object.freeze({
    quoteStatus: 'success' as const,
    quoteSuccessResult: Object.freeze({ quote: parsed })
  })
}

function getSwapQuoteErrorMessage(error: unknown): string {
  if (isNymTunnelError(error)) return NYM_BROADCAST_UNAVAILABLE_MESSAGE
  if (error instanceof FetchTimeoutError) return 'Swap quote request timed out. Please try again.'
  if (error instanceof FetchResponseTooLargeError)
    return 'Swap quotes are temporarily unavailable. Please try again.'
  if (error instanceof FetchHttpError) {
    if (error.status === 429) return 'Swap service is busy. Please try again shortly.'
    if (error.status >= 500) return 'Swap quotes are temporarily unavailable. Please try again.'
    return error.detail || 'Unable to get a swap quote. Please try again.'
  }
  if (error instanceof TypeError) return 'Unable to connect to the swap service. Please try again.'
  return error instanceof Error ? error.message : 'Unable to get a swap quote. Please try again.'
}

/**
 * Fetches cross-chain swap quote from the API
 */
export async function fetchQuote(params: QuoteParams): Promise<QuoteResult> {
  assertMainnetProtocolFeature('Swap')
  try {
    const requestBody = createNearIntentsQuoteRequest({
      originAsset: params.originAsset,
      destinationAsset: params.destinationAsset,
      amount: params.amount,
      refundTo: params.refundTo,
      recipient: params.recipient,
      dry: false,
      swapType: 'EXACT_INPUT',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'DESTINATION_CHAIN',
      depositType: 'ORIGIN_CHAIN',
      referral: NOIR_SWAP_REFERRAL,
      slippageTolerance: params.slippageTolerance ?? 50,
      appFees: NOIR_SWAP_APP_FEES
    })

    const response = await requestNearIntentsQuote(
      ONE_CLICK_API_URL,
      requestBody,
      (url, init) => fetchWithTimeout(url, { ...init, timeoutMs: 20000, maxBytes: 1024 * 1024 }),
      { viewer: params.viewer, signal: params.signal }
    )

    const data = await response.json()

    if (data?.quote) {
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
          !sameAddress(echoed.refundTo, requestBody.refundTo) ||
          !sameAddress(echoed.recipient, requestBody.recipient) ||
          !matchesNearIntentsQuoteViewer(echoed, params.viewer) ||
          Number(echoed.slippageTolerance) !== requestBody.slippageTolerance
        ) {
          throw new Error('Near Intents quote changed its request')
        }
      }
      return parseQuoteSuccessResponse(data)
    } else {
      return {
        quoteStatus: 'error',
        message: data?.message || 'Failed to get quote'
      }
    }
  } catch (error) {
    return {
      quoteStatus: 'error',
      message: getSwapQuoteErrorMessage(error)
    }
  }
}
