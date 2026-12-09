import type { UnlockResult } from './zcash-wallet-runtime-client'

export function getUnlockFailureMessage(result: UnlockResult): string {
  if (result.failure === 'credential_missing' || result.failure === 'credential_invalid') {
    return "Couldn't verify your wallet access data."
  }
  if (result.failure === 'account_unavailable') {
    return "Couldn't load your account. Reopen Noir Wallet and try again."
  }
  if (result.failure !== 'wrong_password') return "Couldn't unlock your wallet. Try again."
  if (result.remainingAttempts !== undefined && result.remainingAttempts <= 2) {
    return `Incorrect password. ${result.remainingAttempts} attempts remaining.`
  }
  return 'Incorrect password'
}
