import { MIN_SHIELDING_BALANCE_MESSAGE } from './shielding'
import { isRpcEndpointError } from '@/lib/errors'
import { classifyRequestFailure } from '@/lib/fetch/errors'

export const WALLET_BUSY_MESSAGE = 'Wallet is temporarily busy. Please try again in a moment.'
export const RPC_ENDPOINT_UNAVAILABLE_MESSAGE = 'Could not connect to Zcash. Try again in a moment.'
export const ZCASH_TRANSACTION_EXPIRED_MESSAGE = 'Your transaction expired before it was mined.'

export function isZcashTransactionExpired(error: unknown): boolean {
  const message = error instanceof Error ? error.message : error
  return (
    typeof message === 'string' &&
    (message === ZCASH_TRANSACTION_EXPIRED_MESSAGE ||
      /\btransaction must not be mined at a block height\(\d+\) greater than its expiry height\(\d+\)|\btx-expired\b/i.test(
        message
      ))
  )
}

export function zcashSubmissionFailure(error: unknown) {
  return {
    status: 'failed' as const,
    notified: true,
    ...(isZcashTransactionExpired(error) && { failureReason: 'expired' as const })
  }
}

export function isSyncBusyError(message: string): boolean {
  return message.includes('SYNC_BUSY')
}

export function isStaleWalletRpcError(message: string): boolean {
  return message.includes('STALE_WALLET_RPC')
}

export function isWalletDirtyError(message: string): boolean {
  return message.includes('WALLET_DIRTY')
}

export function isWalletNotInitializedError(message: string): boolean {
  return message.includes('Wallet not initialized:')
}

/**
 * WASM rejects creating an account whose name already exists. This surfaces when
 * concurrent unlock/sync flows both try to create the same account; the account
 * is present, so callers can safely adopt the existing one.
 */
export function isAccountAlreadyExistsError(message: string): boolean {
  return /already exists/i.test(message)
}

export function isRetryableWalletRpcError(message: string): boolean {
  return (
    isSyncBusyError(message) ||
    isStaleWalletRpcError(message) ||
    isWalletDirtyError(message) ||
    isWalletNotInitializedError(message)
  )
}

export function bonsaiQueryFailure(
  error: unknown
): 'activation-unknown' | 'pq-unavailable' | undefined {
  const raw = error instanceof Error ? error.message : error
  if (typeof raw !== 'string') return
  switch (raw.replace(/^An generic error occurred: /, '')) {
    case 'Unable to confirm NU8 activation on the synced chain.':
      return 'activation-unknown'
    case 'The selected Lightwalletd cannot serve Bonsai queries.':
      return 'pq-unavailable'
  }
}

export function getRetryableWalletRpcUserMessage(message: string): string {
  if (isZcashTransactionExpired(message)) return ZCASH_TRANSACTION_EXPIRED_MESSAGE
  if (bonsaiQueryFailure(message) === 'pq-unavailable') return RPC_ENDPOINT_UNAVAILABLE_MESSAGE
  if (/shield(?:ing)?[\s\S]*InsufficientFunds/i.test(message)) {
    return MIN_SHIELDING_BALANCE_MESSAGE
  }
  if (isRetryableWalletRpcError(message)) return WALLET_BUSY_MESSAGE
  return (
    classifyRequestFailure(message)?.userMessage ??
    (isRpcEndpointError(message) ? RPC_ENDPOINT_UNAVAILABLE_MESSAGE : message)
  )
}
