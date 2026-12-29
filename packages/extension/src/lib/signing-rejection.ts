import { LEDGER_ACTION_REFUSED_MESSAGE, ledgerUserErrorMessage } from '@/lib/ledger/user-error'

export const USER_REJECTED_SIGNATURE_MESSAGE =
  'You rejected the signature. Review this action again.'

const USER_REJECTED_SIGNING_MESSAGES = new Set([
  'Ledger request was cancelled',
  'Ledger signing was cancelled',
  'Ledger signing was cancelled. Review this action again.',
  'Ledger approval was closed',
  'Ledger signing tab was closed',
  LEDGER_ACTION_REFUSED_MESSAGE,
  'Request was rejected on the Ledger device.',
  'Keystone signing was cancelled',
  'The operation was rejected by the user.'
])

function readCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

function readMessage(error: unknown): string {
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

export function isUserRejectedSigning(error: unknown): boolean {
  const code = readCode(error)
  if (code === 'user-rejected' || code === 'USER_REJECTED') return true
  const message = readMessage(error)
  if (USER_REJECTED_SIGNING_MESSAGES.has(message)) return true
  if (/Ledger NEAR app rejected the request \(0x6985\)/i.test(message)) return true
  return ledgerUserErrorMessage(error) === LEDGER_ACTION_REFUSED_MESSAGE
}
