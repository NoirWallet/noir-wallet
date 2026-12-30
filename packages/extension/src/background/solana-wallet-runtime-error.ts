import { createSolanaWalletRuntimeError, type SolanaWalletRuntimeError } from '@/core/chains/solana'
import { SolanaRpcError, SolanaTransferError } from '@/infrastructure/chains/solana'
import { isUserRejectedSigning } from '@/lib/signing-rejection'
import { isLedgerSigningExpiryMessage } from '@/lib/signing-timeout'

export function mapSolanaWalletRuntimeError(error: unknown): SolanaWalletRuntimeError {
  if (error instanceof SolanaTransferError) {
    return createSolanaWalletRuntimeError(error.code)
  }
  if (
    error instanceof SolanaRpcError &&
    (error.code === 'timeout' ||
      error.code === 'network-unavailable' ||
      error.code === 'rate-limited')
  ) {
    return createSolanaWalletRuntimeError('network-unavailable')
  }
  if (error instanceof Error && /no Solana ChainAccount/i.test(error.message)) {
    return createSolanaWalletRuntimeError('account-unavailable')
  }
  if (error instanceof Error && isLedgerSigningExpiryMessage(error.message)) {
    return Object.freeze({ code: 'expired' as const, message: error.message })
  }
  if (error instanceof Error && /expired/i.test(error.message)) {
    return createSolanaWalletRuntimeError('expired')
  }
  if (
    error instanceof Error &&
    (/invalid Solana transfer intent/i.test(error.message) ||
      /asset does not match/i.test(error.message) ||
      /fingerprint does not match/i.test(error.message))
  ) {
    return createSolanaWalletRuntimeError('invalid-request')
  }
  if (isUserRejectedSigning(error)) {
    return createSolanaWalletRuntimeError('user-rejected')
  }
  return createSolanaWalletRuntimeError('request-failed')
}
