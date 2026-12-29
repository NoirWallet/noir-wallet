import { ledgerUserErrorMessage } from '@/lib/ledger/user-error'
import { isEvmMessageSigningRejected } from '@/lib/hardware-signing-error'
import { isUserRejectedSigning, USER_REJECTED_SIGNATURE_MESSAGE } from '@/lib/signing-rejection'

const LEDGER_REQUEST_EXPIRED = 'Ledger request expired. Review this action again.'
const LEDGER_SIGNING_COULD_NOT_START = 'Ledger signing could not start'

export function signingFailureMessage(error: unknown): string | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (message === LEDGER_REQUEST_EXPIRED) return LEDGER_REQUEST_EXPIRED
  if (message === 'Keystone signing request expired. Review this action again.') return message
  if (message === LEDGER_SIGNING_COULD_NOT_START) return LEDGER_SIGNING_COULD_NOT_START
  if (isUserRejectedSigning(error)) return USER_REJECTED_SIGNATURE_MESSAGE
  return (
    ledgerUserErrorMessage(error) ??
    (isEvmMessageSigningRejected(error) ? USER_REJECTED_SIGNATURE_MESSAGE : null)
  )
}
