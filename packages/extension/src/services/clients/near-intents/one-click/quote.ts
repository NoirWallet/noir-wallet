import type { IntentsAppFee, NoirIntentsReferral } from '@/config/intents'
import { fetchWithTimeout, jsonRequestInit } from '@/lib/fetch-utils'
import { assertMainnetProtocolFeature } from '@/lib/runtime-network'
import { INTENTS_API_BASE, QUOTE_MAX_BYTES, QUOTE_TIMEOUT_MS } from '../constants'
import {
  parseOneClickDepositMemo,
  type OneClickViewer
} from '@/core/transactions/domain/one-click-order'
import {
  isOneClickResponseRecord,
  readOneClickRawAmount,
  readOneClickString
} from './response-fields'

export interface OneClickQuoteRequest {
  readonly dry: boolean
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT' | 'FLEX_INPUT'
  readonly slippageTolerance: number
  readonly originAsset: string
  readonly depositType: 'ORIGIN_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly destinationAsset: string
  readonly amount: string
  readonly refundTo: string
  readonly refundType: 'ORIGIN_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly recipient: string
  readonly recipientType: 'DESTINATION_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly referral: NoirIntentsReferral
  readonly confidentiality?: 'basic'
  readonly depositMode?: 'SIMPLE'
  readonly appFees?: readonly IntentsAppFee[]
  readonly deadline: string
  readonly quoteWaitingTimeMs: number
}

export interface OneClickQuoteOptions {
  readonly viewer: OneClickViewer | null
  readonly signal?: AbortSignal
}

export function createOneClickQuoteRequest(
  input: Omit<OneClickQuoteRequest, 'deadline' | 'quoteWaitingTimeMs'>
): OneClickQuoteRequest {
  return {
    ...input,
    deadline: new Date(Date.now() + 60 * 60_000).toISOString(),
    quoteWaitingTimeMs: input.confidentiality === 'basic' ? 0 : 3_000
  }
}

export function requestOneClickQuote<Result>(
  endpoint: string,
  quote: OneClickQuoteRequest,
  request: (url: string, init: RequestInit) => Promise<Result>,
  options: OneClickQuoteOptions
): Promise<Result> {
  const viewer = quote.dry ? null : options.viewer
  if (viewer === undefined) throw new Error('1Click quote owner must be specified')
  return request(
    `${endpoint}/quote`,
    jsonRequestInit(
      { method: 'POST', signal: options.signal },
      { ...quote, user: viewer?.walletAddress, userChainFamily: viewer?.chainFamily }
    )
  )
}

export function fetchOneClickQuoteResponse(url: string, init: RequestInit): Promise<Response> {
  return fetchWithTimeout(url, { ...init, timeoutMs: QUOTE_TIMEOUT_MS, maxBytes: QUOTE_MAX_BYTES })
}

export async function postExactQuote(body: object, signal?: AbortSignal): Promise<unknown> {
  assertMainnetProtocolFeature('Swap')
  const response = await fetchOneClickQuoteResponse(`${INTENTS_API_BASE}/quote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  })
  return response.json() as unknown
}

export function matchesOneClickQuoteViewer(
  echoed: Readonly<Record<string, unknown>>,
  viewer: OneClickViewer | null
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

export function parseOneClickQuote(value: unknown) {
  if (!isOneClickResponseRecord(value) || !isOneClickResponseRecord(value.quote)) {
    throw new Error('Invalid Near Intents quote response')
  }
  const quote = value.quote
  const deadline = readOneClickString(quote.deadline, 'deadline')
  const depositMemo =
    quote.depositMemo == null || quote.depositMemo === ''
      ? undefined
      : parseOneClickDepositMemo(quote.depositMemo, 'Near Intents deposit memo')
  if (!Number.isSafeInteger(Date.parse(deadline))) {
    throw new Error('Invalid Near Intents deadline')
  }
  const parsed = Object.freeze({
    amountIn: readOneClickRawAmount(quote.amountIn, 'input amount'),
    amountOut: readOneClickRawAmount(quote.amountOut, 'output amount'),
    minAmountOut: readOneClickRawAmount(quote.minAmountOut, 'minimum output amount'),
    amountInFormatted: readOneClickString(quote.amountInFormatted, 'formatted input amount'),
    amountOutFormatted: readOneClickString(quote.amountOutFormatted, 'formatted output amount'),
    ...(quote.amountInUsd === undefined
      ? {}
      : { amountInUsd: readOneClickString(quote.amountInUsd, 'input USD amount') }),
    ...(quote.amountOutUsd === undefined
      ? {}
      : { amountOutUsd: readOneClickString(quote.amountOutUsd, 'output USD amount') }),
    depositAddress: readOneClickString(quote.depositAddress, 'deposit address'),
    ...(depositMemo ? { depositMemo } : {}),
    deadline
  })
  if (BigInt(parsed.minAmountOut) > BigInt(parsed.amountOut)) {
    throw new Error('Near Intents minimum output exceeds its expected output')
  }
  return parsed
}

export type OneClickQuote = ReturnType<typeof parseOneClickQuote>
