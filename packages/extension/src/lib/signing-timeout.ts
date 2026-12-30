export const LEDGER_REQUEST_EXPIRED = 'Ledger request expired. Review this action again.'

export const LEDGER_CONFIRMATION_TIMED_OUT =
  'Ledger confirmation timed out. Finish or reject the request on your Ledger, then review this action again.'

export const SIGNING_REVIEW_EXPIRED = 'The review expired. Review this action again.'

const SIGNING_REVIEW_EXPIRED_MESSAGES = new Set([
  SIGNING_REVIEW_EXPIRED,
  'Signing request expired',
  'NEAR signing request expired',
  'The NEAR signing request expired',
  'The Solana signing request expired',
  'RHEA Swap review is unavailable or expired',
  'RHEA Swap review is expired'
])

export function isLedgerSigningExpiryMessage(message: string): boolean {
  return message === LEDGER_REQUEST_EXPIRED || message === LEDGER_CONFIRMATION_TIMED_OUT
}

export function isSigningReviewExpiredMessage(message: string): boolean {
  return SIGNING_REVIEW_EXPIRED_MESSAGES.has(message)
}

export function readErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message
  }
  return ''
}
