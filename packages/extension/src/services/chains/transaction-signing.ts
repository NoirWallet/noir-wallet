import { KeyringError, type SigningResult } from '@/core/keyring/ports'
import { CHAIN_FAMILY_POLICY, type AdapterFamily } from '@/config/multichain-feature-flags'

export function isUnrecoverableSigningError(error: unknown): boolean {
  return (
    error instanceof KeyringError &&
    (error.code === 'SIGNING_COMMAND_EXPIRED' ||
      error.code === 'SIGNING_COMMAND_NOT_FOUND' ||
      error.code === 'SIGNING_COMMAND_CANCELLED')
  )
}

export async function signTransaction(
  family: Exclude<AdapterFamily, 'zcash'>,
  operation: {
    persistApproval: () => Promise<void>
    confirm: () => Promise<SigningResult>
    failApproval: () => Promise<void>
  }
): Promise<SigningResult> {
  try {
    await operation.persistApproval()
  } catch (cause) {
    await operation.failApproval()
    throw new Error(
      `Approved ${CHAIN_FAMILY_POLICY[family].label} signing request could not be persisted`,
      family === 'evm' ? { cause } : undefined
    )
  }
  try {
    return await operation.confirm()
  } catch (error) {
    if (isUnrecoverableSigningError(error)) await operation.failApproval()
    throw error
  }
}
