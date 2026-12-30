import { ledgerUserErrorMessage } from '@/lib/ledger/user-error'
import { isEvmMessageSigningRejected } from '@/lib/hardware-signing-error'
import { isUserRejectedSigning, USER_REJECTED_SIGNATURE_MESSAGE } from '@/lib/signing-rejection'
import {
  isLedgerSigningExpiryMessage,
  isSigningReviewExpiredMessage,
  LEDGER_CONFIRMATION_TIMED_OUT,
  readErrorMessage,
  SIGNING_REVIEW_EXPIRED
} from '@/lib/signing-timeout'
import type { Translator } from '@/i18n/translator'

const LEDGER_SIGNING_COULD_NOT_START = 'Ledger signing could not start'

export function signingFailureMessage(error: unknown): string | null {
  const message = readErrorMessage(error)
  if (isLedgerSigningExpiryMessage(message)) return LEDGER_CONFIRMATION_TIMED_OUT
  if (isSigningReviewExpiredMessage(message)) return SIGNING_REVIEW_EXPIRED
  if (message === 'Keystone signing request expired. Review this action again.') return message
  if (message === LEDGER_SIGNING_COULD_NOT_START) return LEDGER_SIGNING_COULD_NOT_START
  if (isUserRejectedSigning(error)) return USER_REJECTED_SIGNATURE_MESSAGE
  return (
    ledgerUserErrorMessage(error) ??
    (isEvmMessageSigningRejected(error) ? USER_REJECTED_SIGNATURE_MESSAGE : null)
  )
}

export function presentSigningTimeout(message: string, t: Translator): string {
  if (message === LEDGER_CONFIRMATION_TIMED_OUT) return t('signing.ledgerConfirmationTimedOut')
  if (message === SIGNING_REVIEW_EXPIRED) return t('signing.reviewExpired')
  return message
}
