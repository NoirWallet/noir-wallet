import { CONFIDENTIAL_SESSION_REQUIRED_ERROR } from '@/core/transactions/confidential-funding-binding'
import { getRheaSwapMinimumAmount } from '@/services/clients/crosschain-dex/error'
import { readNearBalanceShortage } from '@/core/chains/near/balance-shortage'
import { english, type Translator } from '@/i18n/translator'
import {
  NO_SWAP_ROUTE_NOTICE,
  classifyError,
  isWalletLockedError,
  type ErrorBalanceSymbols
} from '@/lib/errors'
import { isNearAccessKeyUnavailableMessage } from '@/lib/near-access-key-unavailable'

export { readNearBalanceShortage }

export { NO_SWAP_ROUTE_NOTICE }
export const SWAP_APPROVAL_FAILED = english('swap.unableToSwap')
export const SWAP_PROVIDER_UNAVAILABLE = 'Selected provider unavailable.'
export const SWAP_SLIPPAGE_SUGGESTION = 'Unable to swap. Try adjusting slippage.'
export const SWAP_QUOTE_EXPIRED = english('swap.quoteExpired')
export const SWAP_QUOTE_UNAVAILABLE = 'Quote unavailable. Please try again.'
export const SWAP_FEE_UNAVAILABLE = english('send.feeUnavailable')

const PRICE_CHANGED = 'The price changed. Get a new quote.'

export function presentNearBalanceShortage(
  message: string | null | undefined,
  t: Translator
): string | null {
  if (!message) return null
  const shortage = readNearBalanceShortage(message)
  return shortage ? t('swap.notEnoughNear', shortage) : message
}

export function getSwapQuoteRetryLabel(
  message: string | null | undefined,
  t: Translator
): string | undefined {
  if (message === SWAP_QUOTE_EXPIRED) return t('swap.newQuote')
  if (message === SWAP_PROVIDER_UNAVAILABLE) return t('swap.findProviders')
  return undefined
}

export function getSwapQuoteNotice(
  message: string | null | undefined,
  t: Translator = english
): string | null {
  if (!message) return null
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

export function getSwapQuoteFailureMessage(error: unknown, symbols?: ErrorBalanceSymbols): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (isNearAccessKeyUnavailableMessage(message)) {
    return english('send.nearAddFullAccessKey')
  }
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
  if (/unsupported destination token|destinationtoken.*not supported/i.test(reason)) {
    return 'This destination is unavailable for this swap. Choose another asset.'
  }
  if (/\b(?:crossChainTimeoutMs|sameChainTimeoutMs|quoteWaitingTimeMs)\b/i.test(reason)) {
    return SWAP_QUOTE_UNAVAILABLE
  }
  const classified = classifyError(error, symbols)
  if (classified.requestFailure) return classified.userMessage
  if (hasSwapTimeoutReason(message)) return 'Request timed out.'
  if (classified.balanceAsset || isWalletLockedError(error)) return classified.userMessage
  if (isSwapRouteUnavailable(error)) return NO_SWAP_ROUTE_NOTICE
  return classified.retryable ? SWAP_QUOTE_UNAVAILABLE : classified.userMessage
}
