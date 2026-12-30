import {
  externalShieldDepositFailureMessage,
  type ExternalShieldDepositError
} from '@/core/services/confidential-funding/confidential-external-deposit'
import { NO_SWAP_ROUTE_NOTICE } from '@/core/services/rhea-swap/rhea-swap-error'
import type { Translator } from '@/i18n/translator'
import { readNearBalanceShortage } from '@/infrastructure/chains/near/near-rpc-client'
import { classifyError } from '@/lib/errors'
import { signingFailureMessage } from '@/popup/services/signing-error'
import { ConfidentialFundingApiError, isRecord } from './confidential-http'

const NO_ROUTE = 'RECEIVE_NO_ROUTE'
const INVALID_QUOTE = 'RECEIVE_INVALID_QUOTE'
const UNAVAILABLE = 'RECEIVE_UNAVAILABLE'

export function shieldDepositErrorMessage(error: ExternalShieldDepositError, request: unknown) {
  if (
    error.stage !== 'quote' ||
    !isRecord(request) ||
    !isRecord(request.source) ||
    request.source.amountRaw !== undefined
  )
    return error.message
  const cause = error.cause
  if (!(cause instanceof ConfidentialFundingApiError)) {
    return error.message === 'RHEA Send is unavailable' ? UNAVAILABLE : INVALID_QUOTE
  }
  if (cause.status === null || cause.status >= 500 || [401, 403, 408, 429].includes(cause.status))
    return UNAVAILABLE
  const failure = classifyError(cause)
  return !failure.retryable && failure.userMessage === NO_SWAP_ROUTE_NOTICE ? NO_ROUTE : UNAVAILABLE
}

export function shieldReceiveFailureMessage(error: unknown, t: Translator): string {
  const signing = signingFailureMessage(error)
  if (signing) return signing
  if (error instanceof Error && 'depositStage' in error && error.depositStage === 'quote') {
    if (error.message === NO_ROUTE) return t('portfolio.receiveRouteUnavailable')
    if (error.message === INVALID_QUOTE) return t('portfolio.receiveVerificationFailed')
    return t('portfolio.receiveAddressFailed')
  }
  const message = externalShieldDepositFailureMessage(error)
  const shortage = readNearBalanceShortage(message)
  return shortage ? t('swap.notEnoughNear', shortage) : message
}
