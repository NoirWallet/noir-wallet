import { KeyringError, type SigningResult } from '@/core/keyring/ports'
import type { AdapterFamily } from '@/core/chains/chain-adapter'

const names = {
  evm: 'EVM',
  bitcoin: 'Bitcoin',
  near: 'NEAR',
  solana: 'Solana'
} satisfies Record<Exclude<AdapterFamily, 'zcash'>, string>

export function isUnrecoverableSigningError(error: unknown): boolean {
  return (
    error instanceof KeyringError &&
    (error.code === 'SIGNING_COMMAND_EXPIRED' ||
      error.code === 'SIGNING_COMMAND_NOT_FOUND' ||
      error.code === 'SIGNING_COMMAND_CANCELLED')
  )
}

export async function signTransaction(
  family: keyof typeof names,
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
      `Approved ${names[family]} signing request could not be persisted`,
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
