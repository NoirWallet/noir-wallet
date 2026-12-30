import type { KeyDomainSource } from '@/core/keyring/domain'
import {
  hardwareOperations,
  hardwarePrivateEnabled,
  type DeviceFacts
} from '@/core/keyring/domain/hardware-capabilities'

type PrivateKeyChainFamily = Extract<KeyDomainSource, { kind: 'private-key' }>['chainFamily']

/**
 * Structural wallet source. Imported NEAR keys carry the account index because
 * only index 0 has a signing key; mnemonic and hardware sources do not.
 */
export type NearPrivateExecutionWalletSource =
  | Readonly<{
      kind: 'software' | 'hardware'
      hardware?: DeviceFacts
      vendor?: string
      capabilities?: readonly string[]
    }>
  | Readonly<{
      kind: 'private-key'
      chainFamily: PrivateKeyChainFamily
      accountIndex?: number
    }>

export function supportsNearPrivateExecution(
  walletSource: NearPrivateExecutionWalletSource | null | undefined,
  accountIndex?: number
): boolean {
  if (walletSource?.kind === 'software') return true
  if (walletSource?.kind === 'hardware') {
    const facts =
      walletSource.hardware ??
      (walletSource.vendor && walletSource.capabilities
        ? { vendor: walletSource.vendor, capabilities: walletSource.capabilities }
        : undefined)
    const operations = hardwareOperations(facts, 'near')
    return Boolean(
      operations?.transaction && operations.message && hardwarePrivateEnabled(operations)
    )
  }
  if (walletSource?.kind !== 'private-key') return false
  return walletSource.chainFamily === 'near' && (accountIndex ?? walletSource.accountIndex) === 0
}

export function nearPrivateIdentityKind(
  source: NearPrivateExecutionWalletSource,
  accountIndex: number
) {
  if (!supportsNearPrivateExecution(source, accountIndex)) return 'unavailable'
  return source.kind === 'hardware' ? 'bound' : 'derived'
}
