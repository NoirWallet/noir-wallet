import type { UnlockResult } from './zcash-wallet-runtime-client'

export type UnlockFeedback = { kind: 'password' | 'form'; message: string }

export function getUnlockFailureFeedback(result: UnlockResult): UnlockFeedback {
  if (result.failure === 'credential_missing') {
    return {
      kind: 'form',
      message: 'Wallet access data is missing. Restore from your secret phrase.'
    }
  }
  if (result.failure === 'credential_invalid') {
    return {
      kind: 'form',
      message: 'Wallet access data is damaged. Restore from your secret phrase.'
    }
  }
  if (result.failure === 'operation_failed') {
    return { kind: 'form', message: 'Try unlocking again.' }
  }
  if (result.remainingAttempts !== undefined && result.remainingAttempts <= 2) {
    return {
      kind: 'password',
      message: `Incorrect password. ${result.remainingAttempts} attempts remaining.`
    }
  }
  return { kind: 'password', message: 'Incorrect password' }
}
