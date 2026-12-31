import { CONFIDENTIAL_SESSION_REQUIRED_ERROR } from '@/core/services/confidential-funding/confidential-funding-model'
import {
  getRheaSwapMinimumAmount,
  NO_SWAP_ROUTE_NOTICE
} from '@/core/services/rhea-swap/rhea-swap-error'
import { english, type Translator } from '@/i18n/translator'
import { classifyError, isWalletLockedError, type ErrorBalanceSymbols } from '@/lib/errors'

export { NO_SWAP_ROUTE_NOTICE }
export const SWAP_APPROVAL_FAILED = english('swap.unableToSwap')
export const SWAP_SIMULATION_FAILED = 'Unable to swap. Get a new quote.'
export const SWAP_SLIPPAGE_SUGGESTION = 'Unable to swap. Try adjusting slippage.'
export const SWAP_QUOTE_EXPIRED = english('swap.quoteExpired')
export const SWAP_QUOTE_UNAVAILABLE = 'Quote unavailable. Please try again.'

const PRICE_CHANGED = 'The price changed. Get a new quote.'

export function getSwapQuoteRetryLabel(
  message: string | null | undefined,
  t: Translator
): string | undefined {
  if (message === SWAP_QUOTE_EXPIRED) return t('swap.newQuote')
  return undefined
}

export function getSwapQuoteNotice(
  message: string | null | undefined,
  t: Translator = english
): string | null {
  if (!message) return null
  if (message === SWAP_SIMULATION_FAILED) return t('swap.unableToSwap')
  if (message === NO_SWAP_ROUTE_NOTICE) return t('swap.noRoute')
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

export function getSwapQuoteFailureMessage(error: unknown, symbols?: ErrorBalanceSymbols): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (message === 'RHEA Swap quote session was not found') return SWAP_QUOTE_EXPIRED
  const notice = getSwapQuoteNotice(message)
  if (notice) return notice
  if (message === CONFIDENTIAL_SESSION_REQUIRED_ERROR) return message
  if (isSwapQuotePriceMoved(error)) return PRICE_CHANGED
  const reason = readSwapErrorReason(message)
  if (/\bquote (?:has )?expired\b/i.test(message) || /\bquote (?:has )?expired\b/i.test(reason)) {
    return SWAP_QUOTE_EXPIRED
  }
  if (message === 'Gas limit is below the estimated gas required') {
    return 'Increase the gas limit in network fee settings.'
  }
  const classified = classifyError(error, symbols)
  return classified.requestFailure || classified.balanceAsset || isWalletLockedError(error)
    ? classified.userMessage
    : NO_SWAP_ROUTE_NOTICE
}
