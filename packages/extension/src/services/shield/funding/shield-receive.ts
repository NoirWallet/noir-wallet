import {
  externalShieldDepositFailureMessage,
  type ExternalShieldDepositError
} from './external-deposit'
import type { Translator } from '@/i18n/translator'
import { isNoSwapRouteError } from '@/lib/errors'
import {
  ConfidentialFundingApiError,
  isRecord
} from '@/services/clients/near-intents/confidential/http'
import { presentSigningTimeout, signingFailureMessage } from '@/services/hardware/signing-error'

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
  return isNoSwapRouteError(cause) ? NO_ROUTE : UNAVAILABLE
}

export function isShieldReceiveRouteUnavailable(error: unknown): boolean {
  return (
    error instanceof Error &&
    'depositStage' in error &&
    error.depositStage === 'quote' &&
    error.message === NO_ROUTE
  )
}

export function shieldReceiveFailureMessage(error: unknown, t: Translator): string {
  const signing = signingFailureMessage(error)
  if (signing) return presentSigningTimeout(signing, t)
  if (error instanceof Error && 'depositStage' in error && error.depositStage === 'quote') {
    if (isShieldReceiveRouteUnavailable(error)) return t('portfolio.receiveRouteUnavailable')
    if (error.message === INVALID_QUOTE) return t('portfolio.receiveVerificationFailed')
    return t('portfolio.receiveAddressFailed')
  }
  return externalShieldDepositFailureMessage(error, t)
}
