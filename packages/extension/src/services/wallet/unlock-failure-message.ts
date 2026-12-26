import type { UnlockResult } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import type { MessageKey } from '@/i18n/translator'

export type UnlockFeedback =
  | { kind: 'password' | 'form'; key: MessageKey; values?: { count: number } }
  | { kind: 'form'; message: string }

export function getUnlockFailureFeedback(result: UnlockResult): UnlockFeedback {
  if (result.failure === 'credential_missing') {
    return { kind: 'form', key: 'onboarding.missingCredential' }
  }
  if (result.failure === 'credential_invalid') {
    return { kind: 'form', key: 'onboarding.invalidCredential' }
  }
  if (result.failure === 'operation_failed') {
    return { kind: 'form', key: 'onboarding.retryUnlock' }
  }
  if (result.remainingAttempts === 1) return { kind: 'password', key: 'onboarding.lastAttempt' }
  if (result.remainingAttempts !== undefined && result.remainingAttempts <= 2) {
    return {
      kind: 'password',
      key: 'onboarding.remainingAttempts',
      values: { count: result.remainingAttempts }
    }
  }
  return { kind: 'password', key: 'onboarding.incorrectPassword' }
}
