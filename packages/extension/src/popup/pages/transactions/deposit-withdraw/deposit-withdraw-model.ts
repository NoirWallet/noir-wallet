import type { DepositWithdrawCatalog } from './hooks/use-deposit-withdraw-catalog'
import type { DepositWithdrawQuote } from './hooks/use-deposit-withdraw-quote'
import type { DepositWithdrawSelection } from './hooks/use-deposit-withdraw-selection'
import type { DepositWithdrawSession } from './hooks/use-deposit-withdraw-session'
import type { DepositWithdrawShieldReview } from './hooks/use-deposit-withdraw-shield-review'
import { classifyError, type ErrorBalanceSymbols } from '@/lib/errors'
import {
  getSwapQuoteFailureMessage,
  getSwapQuoteNotice,
  SWAP_QUOTE_DISPLAY_ERROR
} from '@/services/swap/providers/rhea/quote-errors'

export function shieldActionErrorMessage(
  error: unknown,
  balanceSymbols?: ErrorBalanceSymbols
): string {
  const quoteMessage = getSwapQuoteFailureMessage(error)
  if (quoteMessage) return getSwapQuoteNotice(quoteMessage) ?? quoteMessage
  return classifyError(error, balanceSymbols).userMessage
}

export const shieldNoRouteNotice = getSwapQuoteNotice(SWAP_QUOTE_DISPLAY_ERROR)

export type DepositWithdrawModel = DepositWithdrawSession &
  DepositWithdrawCatalog &
  DepositWithdrawSelection &
  DepositWithdrawQuote &
  DepositWithdrawShieldReview
