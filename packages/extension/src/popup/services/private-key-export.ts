import { detectPrivateKeyImport } from '@/core/keyring/application/private-key-import-detection'
import type { AccountNetworkView } from '@/core/accounts/account-networks-view'

export type PrivateKeyExportFormat = 'hex' | 'wif' | 'base58' | 'near_ed25519' | 'near_ml_dsa_65'

export function isValidPrivateKeyExport(
  family: AccountNetworkView['chain']['family'],
  value: Readonly<{ privateKey?: unknown; format?: unknown }>
): value is Readonly<{ privateKey: string; format: PrivateKeyExportFormat }> {
  if (typeof value.privateKey !== 'string') return false
  switch (family) {
    case 'evm':
      return value.format === 'hex' && /^0x[0-9a-f]{64}$/.test(value.privateKey)
    case 'bitcoin':
      return value.format === 'wif' && /^[1-9A-HJ-NP-Za-km-z]{51,52}$/.test(value.privateKey)
    case 'solana':
      return value.format === 'base58' && /^[1-9A-HJ-NP-Za-km-z]{87,88}$/.test(value.privateKey)
    case 'near':
      return (
        (value.format === 'near_ed25519' &&
          /^ed25519:[1-9A-HJ-NP-Za-km-z]{87,88}$/.test(value.privateKey)) ||
        (value.format === 'near_ml_dsa_65' &&
          detectPrivateKeyImport(value.privateKey)?.format === 'near-ml-dsa-65')
      )
    default:
      return false
  }
}

export function getPrivateKeyExportErrorMessage(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason)
  if (/credential envelope authentication failed|incorrect password/i.test(message)) {
    return 'Incorrect password. Please try again.'
  }
  return message || 'Private-key export failed'
}
