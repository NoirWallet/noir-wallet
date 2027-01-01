import { CONFIDENTIAL_SESSION_REQUIRED_ERROR } from '@/core/transactions/confidential-funding-binding'
import { getRheaSwapMinimumAmount } from '@/services/clients/crosschain-dex/error'
import { readNearBalanceShortage } from '@/core/chains/near/balance-shortage'
import { english, type Translator } from '@/i18n/translator'
import {
  NO_SWAP_ROUTE_NOTICE,
  classifyError,
  isNoSwapRouteError,
  isWalletLockedError,
  type ErrorBalanceSymbols
} from '@/lib/errors'
import { isNearAccessKeyUnavailableMessage } from '@/lib/near-access-key-unavailable'
import type { BlockedSwapReview } from './rhea/rhea-review'

export { readNearBalanceShortage }

export { NO_SWAP_ROUTE_NOTICE }
export const SWAP_PROVIDER_UNAVAILABLE = english('swap.providerUnavailable')
export const SWAP_SLIPPAGE_SUGGESTION = english('swap.adjustSlippage')
export const SWAP_QUOTE_EXPIRED = english('swap.quoteExpired')
export const SWAP_QUOTE_UNAVAILABLE = english('swap.quoteUnavailable')
export const SWAP_FEE_UNAVAILABLE = english('send.feeUnavailable')

const PRICE_CHANGED = english('swap.priceChanged')

const quoteMessages = {
  unavailable: 'swap.quoteUnavailable',
  'no-route': 'swap.noRoute',
  'provider-unavailable': 'swap.providerUnavailable',
  'fee-unavailable': 'send.feeUnavailable',
  'approval-simulation': 'swap.approvalSimulationFailed',
  'swap-simulation': 'swap.simulationFailed',
  slippage: 'swap.adjustSlippage',
  expired: 'swap.quoteExpired',
  timeout: 'swap.quoteTimeout',
  'price-changed': 'swap.priceChanged',
  'details-changed': 'swap.quoteMismatch',
  'unsupported-destination': 'swap.unsupportedDestination',
  'gas-limit': 'swap.increaseGas',
  'near-key': 'send.nearAddFullAccessKey'
} as const

export type SwapQuoteReason = keyof typeof quoteMessages | 'minimum' | 'near-shortage' | 'other'
export interface SwapQuoteIssue {
  reason: SwapQuoteReason
  message: string
}

export class SwapQuoteError extends Error {
  constructor(readonly reason: keyof typeof quoteMessages) {
    super(english(quoteMessages[reason]))
  }
}

export function swapQuoteIssue(
  reason: keyof typeof quoteMessages,
  t: Translator = english
): SwapQuoteIssue {
  return { reason, message: t(quoteMessages[reason]) }
}

export function presentBlockedSwapReview(
  reason: BlockedSwapReview['reason'],
  symbol: string,
  t: Translator = english
) {
  switch (reason) {
    case 'cannot-sign':
      return t('swap.cannotSignRoute')
    case 'approval-unavailable':
      return t('swap.approvalUnavailable')
    case 'insufficient-funds':
      return t('swap.insufficientForFees', { symbol })
    case 'approval-fee-unavailable':
      return t('swap.approvalFeeUnavailable')
  }
}

export function presentNearBalanceShortage(
  message: string | null | undefined,
  t: Translator
): string | null {
  if (!message) return null
  const shortage = readNearBalanceShortage(message)
  return shortage ? t('swap.notEnoughNear', shortage) : message
}

export function getSwapQuoteRetryLabel(
  reason: SwapQuoteReason | null | undefined,
  t: Translator
): string | undefined {
  if (reason === 'expired' || reason === 'swap-simulation') return t('swap.newQuote')
  if (reason === 'provider-unavailable') return t('swap.findProviders')
  return undefined
}

export function getSwapQuoteNotice(
  message: string | null | undefined,
  t: Translator = english,
  reason?: SwapQuoteReason
): string | null {
  if (!message) return null
  if (reason === 'minimum') return message
  if (reason) {
    switch (reason) {
      case 'unavailable':
      case 'no-route':
      case 'expired':
      case 'provider-unavailable':
      case 'fee-unavailable':
      case 'price-changed':
        return t(quoteMessages[reason])
      default:
        return null
    }
  }
  if (message === NO_SWAP_ROUTE_NOTICE) return t('swap.noRoute')
  if (message === SWAP_QUOTE_UNAVAILABLE) return t('swap.quoteUnavailable')
  if (message === SWAP_FEE_UNAVAILABLE) return t('send.feeUnavailable')
  if (message === SWAP_PROVIDER_UNAVAILABLE) return t('swap.providerUnavailable')
  if (message === PRICE_CHANGED) return t('swap.priceChanged')
  if (
    message === SWAP_QUOTE_EXPIRED ||
    message === 'Quote expired. Try again.' ||
    message === 'Shield quote expired. Try again.'
  ) {
    return t('swap.quoteExpired')
  }
  const minimum = getRheaSwapMinimumAmount(message)
  if (!minimum) return null
  return minimum.amount
    ? t('swap.minimumAmount', { amount: minimum.amount })
    : t('swap.belowRouteMinimum')
}

export function isSwapQuoteTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : null
  return message !== null && hasSwapTimeoutReason(message)
}

export function readSwapErrorReason(message: string, depth = 0): string {
  if (depth >= 4) return ''
  const start = message.indexOf('{')
  const end = message.lastIndexOf('}')
  if (start !== -1) {
    try {
      const payload: unknown = JSON.parse(message.slice(start, end + 1))
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        const record = payload as Record<string, unknown>
        for (const key of ['message', 'msg', 'reason', 'error']) {
          if (typeof record[key] === 'string') return readSwapErrorReason(record[key], depth + 1)
        }
      }
    } catch {
      // An invalid upstream response must not become product copy.
    }
    return ''
  }
  return message.trim().replace(/^HTTP \d{3}:\s*/i, '')
}

export function isSwapQuotePriceMoved(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : null
  return (
    message !== null &&
    /^Price moved too much,\s*please re-quote\.?$/i.test(readSwapErrorReason(message))
  )
}

function hasSwapTimeoutReason(value: unknown, depth = 0): boolean {
  if (depth >= 6) return false
  if (typeof value === 'string') {
    const start = value.indexOf('{')
    const reason = start === -1 ? value : value.slice(0, start)
    if (
      /\b(?:quote_timeout|request timed? out|transport (?:timed? out|timeout)|quote (?:timed? out|timeout)|deadline exceeded)\b/i.test(
        reason
      )
    ) {
      return true
    }
    if (start === -1) return false
    try {
      return hasSwapTimeoutReason(
        JSON.parse(value.slice(start, value.lastIndexOf('}') + 1)),
        depth + 1
      )
    } catch {
      return false
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return ['message', 'msg', 'reason', 'error', 'code', 'errorCode', 'apiCode'].some(key =>
    hasSwapTimeoutReason(record[key], depth + 1)
  )
}

export function isSwapRouteUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return (
    /\b(?:confidential_route_unavailable|route_unavailable|route_not_found|no_route|no (?:confidential |supported |swap )?route|route not found|no liquidity|quote response does not contain a valid best route|quoting for this pair is not available|unsupported destination token|destinationToken.*not supported)\b/i.test(
      readSwapErrorReason(message)
    ) && !hasSwapTimeoutReason(message)
  )
}

export function getSwapQuoteIssue(
  error: unknown,
  t: Translator = english,
  symbols?: ErrorBalanceSymbols
): SwapQuoteIssue {
  if (error instanceof SwapQuoteError) return swapQuoteIssue(error.reason, t)
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (isNearAccessKeyUnavailableMessage(message)) {
    return swapQuoteIssue('near-key', t)
  }
  if (message === 'RHEA Swap quote session was not found') return swapQuoteIssue('expired', t)
  if (message === CONFIDENTIAL_SESSION_REQUIRED_ERROR)
    return { reason: 'other', message: CONFIDENTIAL_SESSION_REQUIRED_ERROR }
  if (isSwapQuotePriceMoved(error)) return swapQuoteIssue('price-changed', t)
  const minimum = getRheaSwapMinimumAmount(message)
  if (minimum)
    return {
      reason: 'minimum',
      message: minimum.amount
        ? t('swap.minimumAmount', { amount: minimum.amount })
        : t('swap.belowRouteMinimum')
    }
  const reason = readSwapErrorReason(message)
  if (/\bquote (?:has )?expired\b/i.test(message) || /\bquote (?:has )?expired\b/i.test(reason)) {
    return swapQuoteIssue('expired', t)
  }
  if (message === 'Gas limit is below the estimated gas required') {
    return swapQuoteIssue('gas-limit', t)
  }
  if (/unsupported destination token|destinationtoken.*not supported/i.test(reason)) {
    return swapQuoteIssue('unsupported-destination', t)
  }
  if (/\b(?:crossChainTimeoutMs|sameChainTimeoutMs|quoteWaitingTimeMs)\b/i.test(reason)) {
    return swapQuoteIssue('unavailable', t)
  }
  const classified = classifyError(error, symbols, t)
  if (!classified.requestFailure) {
    if (hasSwapTimeoutReason(message)) return swapQuoteIssue('timeout', t)
    if (!classified.balanceAsset && !isWalletLockedError(error)) {
      if (isSwapRouteUnavailable(error) || isNoSwapRouteError(error))
        return swapQuoteIssue('no-route', t)
      if (classified.retryable) return swapQuoteIssue('unavailable', t)
    }
  }
  return {
    reason: readNearBalanceShortage(message) ? 'near-shortage' : 'other',
    message: classified.userMessage
  }
}

export function getSwapQuoteFailureMessage(error: unknown, symbols?: ErrorBalanceSymbols): string {
  return getSwapQuoteIssue(error, english, symbols).message
}
