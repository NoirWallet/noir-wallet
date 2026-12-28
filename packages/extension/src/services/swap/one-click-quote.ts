import type { RequestOptions } from '@/lib/fetch'
import { RHEA_API_URL, type IntentsAppFee, type NoirIntentsReferral } from '@/config/intents'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import type { OneClickViewer } from '@/core/services/near-intents/one-click-order'

export const NOIR_APP_FEE_RECIPIENT = 'noir_swap.near'

export function readOneClickAppFees(value: unknown): readonly IntentsAppFee[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('1Click quote app fees are invalid')
  const fees = value.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !('recipient' in entry) ||
      !('fee' in entry) ||
      typeof entry.fee !== 'number' ||
      !Number.isInteger(entry.fee) ||
      entry.fee < 0 ||
      entry.fee > 10_000
    ) {
      throw new Error('1Click quote app fees are invalid')
    }
    return {
      recipient: parseNearAccountId(entry.recipient, '1Click quote app fee recipient'),
      fee: entry.fee
    }
  })
  if (fees.reduce((sum, fee) => sum + fee.fee, 0) > 10_000) {
    throw new Error('1Click quote app fee total is invalid')
  }
  if (fees.filter(entry => entry.recipient === NOIR_APP_FEE_RECIPIENT).length > 1) {
    throw new Error('1Click quote has duplicate wallet fees')
  }
  return fees.sort(
    (left, right) => left.recipient.localeCompare(right.recipient) || left.fee - right.fee
  )
}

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
  readonly gasDepositsChainFamily?: 'evm' | 'solana' | 'near'
  readonly gasDepositsAddress?: string
  readonly confidentiality?: 'basic'
  readonly depositMode?: 'SIMPLE'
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

export function requestOneClickQuote(
  quote: OneClickQuoteRequest,
  request: (url: string, init: RequestOptions) => Promise<unknown>,
  options: OneClickQuoteOptions,
  rheaAccessToken: string,
  apiUrl = RHEA_API_URL
): Promise<unknown> {
  const viewer = quote.dry ? null : options.viewer
  if (viewer === undefined) throw new Error('1Click quote owner must be specified')
  const token = rheaAccessToken.trim()
  console.log('token', token)
  if (!token) throw new Error('RHEA Swap is unavailable')
  return request(`${apiUrl.replace(/\/+$/, '')}/proxy/1click/quote`, {
    signal: options.signal,
    headers: { Authentication: `Bearer ${token}` },
    json: { ...quote, user: viewer?.walletAddress, userChainFamily: viewer?.chainFamily }
  })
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
