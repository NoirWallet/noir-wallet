import { createNearWalletRuntimeError, type NearWalletRuntimeError } from '@/core/chains/near'
import { NearRpcError, NearTransferError } from '@/infrastructure/chains/near'
import { isUserRejectedSigning } from '@/lib/signing-rejection'
import { isLedgerSigningExpiryMessage } from '@/lib/signing-timeout'

export function mapNearWalletRuntimeError(error: unknown): NearWalletRuntimeError {
  if (error instanceof NearTransferError) {
    if (error.code === 'insufficient-funds' || error.code === 'insufficient-fee-reserve') {
      return createNearWalletRuntimeError(error.code)
    }
    if (error.code === 'sender-not-found') {
      return createNearWalletRuntimeError('account-unavailable')
    }
    if (error.code === 'access-key-not-found' || error.code === 'access-key-not-full-access') {
      return createNearWalletRuntimeError('access-key-unavailable')
    }
    if (error.code === 'recipient-not-found') {
      return createNearWalletRuntimeError('invalid-request')
    }
  }
  if (
    error instanceof NearRpcError &&
    (error.code === 'timeout' ||
      error.code === 'network-unavailable' ||
      error.code === 'rate-limited')
  ) {
    return createNearWalletRuntimeError('network-unavailable')
  }
  if (error instanceof Error && /no (?:usable )?NEAR ChainAccount/i.test(error.message)) {
    return createNearWalletRuntimeError('account-unavailable')
  }
  if (error instanceof Error && isLedgerSigningExpiryMessage(error.message)) {
    return Object.freeze({ code: 'expired' as const, message: error.message })
  }
  if (error instanceof Error && /expired/i.test(error.message)) {
    return createNearWalletRuntimeError('expired')
  }
  if (
    error instanceof Error &&
    (/invalid NEAR transfer intent/i.test(error.message) ||
      /asset does not match/i.test(error.message) ||
      /fingerprint does not match/i.test(error.message))
  ) {
    return createNearWalletRuntimeError('invalid-request')
  }
  if (isUserRejectedSigning(error)) {
    return createNearWalletRuntimeError('user-rejected')
  }
  return createNearWalletRuntimeError('request-failed')
}
