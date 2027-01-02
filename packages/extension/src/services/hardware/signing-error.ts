import {
  LEDGER_DEVICE_BUSY_MESSAGE,
  LEDGER_SELECTION_CANCELLED_MESSAGE,
  ledgerUserErrorMessage
} from '@/lib/ledger/user-error'
import { isEvmMessageSigningRejected } from '@/lib/hardware-signing-error'
import { isUserRejectedSigning, USER_REJECTED_SIGNATURE_MESSAGE } from '@/lib/signing-rejection'
import {
  isLedgerSigningExpiryMessage,
  isSigningReviewExpiredMessage,
  LEDGER_CONFIRMATION_TIMED_OUT,
  readErrorMessage,
  SIGNING_REVIEW_EXPIRED
} from '@/lib/signing-timeout'
import type { MessageKey, Translator } from '@/i18n/translator'
import { presentError } from '@/lib/errors'
import { classifyLedgerImportError } from './ledger-import-error'

const LEDGER_SIGNING_COULD_NOT_START = 'Ledger signing could not start'

export function isLedgerRequestCancelled(error: unknown): boolean {
  const message = readErrorMessage(error)
  return (
    message === 'Ledger signing was cancelled' ||
    message === 'Ledger Incognito confirmation was cancelled'
  )
}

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

function signingKey(message: string): MessageKey | null {
  if (message === LEDGER_CONFIRMATION_TIMED_OUT) return 'signing.ledgerConfirmationTimedOut'
  if (message === SIGNING_REVIEW_EXPIRED) return 'signing.reviewExpired'
  if (message === USER_REJECTED_SIGNATURE_MESSAGE) return 'signing.rejected'
  if (message === LEDGER_SIGNING_COULD_NOT_START) return 'ledgerApproval.signingCouldNotStart'
  if (message === LEDGER_DEVICE_BUSY_MESSAGE) return 'hardware.ledgerBusy'
  if (message === LEDGER_SELECTION_CANCELLED_MESSAGE) return 'hardware.noLedgerSelected'
  if (message === 'Keystone signing request expired. Review this action again.')
    return 'hardware.requestExpired'
  return null
}

export function presentSigningTimeout(message: string, t: Translator): string {
  const key = signingKey(message)
  return key ? t(key) : message
}

export function hardwareErrorNotice(
  error: unknown
): { messageKey: MessageKey; values?: Readonly<Record<string, string>> } | null {
  const message = readErrorMessage(error)
  if (message === 'Incognito setup was interrupted. Review this action again.') {
    return { messageKey: 'hardware.incognitoInterrupted' }
  }
  if (
    (error instanceof Error && error.name === 'AbortError') ||
    /^(?:(?:Ledger|Keystone) )?(?:signing|request|operation|Incognito confirmation) was cancel(?:l)?ed(?:\. Review this action again\.)?$|^Ledger (?:approval|signing tab) was closed$|^cancel(?:l)?ed by user$/i.test(
      message
    )
  ) {
    return { messageKey: 'hardware.requestCancelled' }
  }
  const notice = classifyLedgerImportError(error)
  if (
    notice.messageKey === 'hardware.unlockLedgerRetry' ||
    notice.messageKey === 'hardware.noLedgerSelected'
  )
    return notice
  const key = signingKey(signingFailureMessage(error) ?? message)
  if (key) return { messageKey: key }
  if (
    notice.messageKey !== 'hardware.ledgerImportFailed' &&
    notice.messageKey !== 'hardware.alreadyImported'
  ) {
    return notice
  }
  return null
}

export function presentHardwareError(
  error: unknown,
  t: Translator,
  fallback: MessageKey = 'hardware.ledgerSignFailed'
): string {
  const notice = hardwareErrorNotice(error)
  return notice ? t(notice.messageKey, notice.values) : presentError(error, t, t(fallback))
}
