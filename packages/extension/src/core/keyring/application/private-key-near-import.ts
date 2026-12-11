import type { PrivateKeyCredentialScope } from '../domain/credential-set'
import type { KeyDomainSource } from '../domain/key-domain'

export type NearPrivateKeyType = 'ed25519' | 'ml-dsa-65'

export interface PrivateKeyWalletIdentityInput {
  readonly scope: PrivateKeyCredentialScope
  readonly publicAccounts: readonly (readonly [string, string, string])[]
  readonly selection?: {
    readonly network: 'mainnet' | 'testnet'
    readonly nearAccountId: string
  }
}

export function isMlDsaPrivateKeyImport(input: {
  readonly chainFamily: string
  readonly privateKey: string
  readonly nearKeyType?: NearPrivateKeyType
}): boolean {
  if (input.chainFamily !== 'near') return false
  return input.nearKeyType === 'ml-dsa-65' || input.privateKey.startsWith('ml-dsa-65:')
}

export function mlDsaPrivateKeyDerivationRequests(): readonly [
  { readonly family: 'near-ml-dsa-65'; readonly accountIndex: 0 },
  { readonly family: 'near-pea'; readonly accountIndex: 0 }
] {
  return Object.freeze([
    Object.freeze({ family: 'near-ml-dsa-65' as const, accountIndex: 0 as const }),
    Object.freeze({ family: 'near-pea' as const, accountIndex: 0 as const })
  ])
}

export function privateKeyWalletIdentityPreimage(
  input: PrivateKeyWalletIdentityInput
): readonly unknown[] {
  const publicAccounts = input.publicAccounts.map(account => [account[0], account[1], account[2]])
  if (input.selection === undefined) {
    return ['noir-imported-private-key-public-v1', input.scope, publicAccounts]
  }
  return [
    'noir-imported-private-key-public-v1',
    input.scope,
    publicAccounts,
    input.selection.network,
    input.selection.nearAccountId
  ]
}

export function mlDsaPrivateKeyExportField(
  source: KeyDomainSource
): { readonly nearKeyType: 'ml-dsa-65' } | Record<string, never> {
  if (
    source.kind === 'private-key' &&
    source.chainFamily === 'near' &&
    source.nearKeyType === 'ml-dsa-65'
  ) {
    return { nearKeyType: 'ml-dsa-65' }
  }
  return {}
}

/**
 * A mnemonic key domain has no nearKeyType. The access-key primary selects the
 * exported NEAR secret. With no primary, a private-key vault still uses its own type.
 */
export function nearPrivateKeyExportField(
  source: KeyDomainSource,
  primaryScheme: NearPrivateKeyType | null
): { readonly nearKeyType: 'ml-dsa-65' } | Record<string, never> {
  if (primaryScheme === 'ml-dsa-65') return { nearKeyType: 'ml-dsa-65' }
  if (primaryScheme === 'ed25519') return {}
  return mlDsaPrivateKeyExportField(source)
}
