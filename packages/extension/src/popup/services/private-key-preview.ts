import type { PrivateKeyImportChainFamily } from '@/core/keyring/application/private-key-import-detection'

export interface PrivateKeyNearDiscoveryAccount {
  readonly accountId: string
  readonly kind: 'named' | 'implicit'
  readonly balanceYocto: string | null
  readonly keySchemes: readonly ('ed25519' | 'ml-dsa-65')[]
  readonly fullAccess: boolean
  readonly alreadyImported: boolean
  readonly existingWalletId?: string
  readonly existingAccountId?: string
}

export interface PrivateKeyNearDiscoveryPreview {
  readonly nearKeyType: 'ed25519' | 'ml-dsa-65'
  readonly implicitAccountId: string | null
  readonly truncated: boolean
  readonly namedLookup: 'ready' | 'unavailable'
  readonly accounts: readonly PrivateKeyNearDiscoveryAccount[]
}

export interface PrivateKeyAddressPreview {
  readonly chainFamily: PrivateKeyImportChainFamily
  readonly addresses: readonly Readonly<{
    chainId: string
    address: string
    addressScheme: string
    preferredForReceive: boolean
  }>[]
  readonly nearDiscovery?: PrivateKeyNearDiscoveryPreview
}

export function parsePrivateKeyPreview(value: unknown): PrivateKeyAddressPreview {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Private-key preview response is invalid')
  }
  const record = value as Record<string, unknown>
  if (
    (record.chainFamily !== 'eip155' &&
      record.chainFamily !== 'bip122' &&
      record.chainFamily !== 'solana' &&
      record.chainFamily !== 'near') ||
    !Array.isArray(record.addresses) ||
    record.addresses.length === 0 ||
    record.addresses.length > 16
  ) {
    throw new Error('Private-key preview response is invalid')
  }
  const addresses = record.addresses.map(value => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error('Private-key preview response is invalid')
    }
    const address = value as Record<string, unknown>
    if (
      typeof address.chainId !== 'string' ||
      typeof address.address !== 'string' ||
      typeof address.addressScheme !== 'string' ||
      typeof address.preferredForReceive !== 'boolean'
    ) {
      throw new Error('Private-key preview response is invalid')
    }
    return Object.freeze({
      chainId: address.chainId,
      address: address.address,
      addressScheme: address.addressScheme,
      preferredForReceive: address.preferredForReceive
    })
  })
  return Object.freeze({
    chainFamily: record.chainFamily,
    addresses: Object.freeze(addresses),
    ...(record.nearDiscovery === undefined
      ? {}
      : { nearDiscovery: parseNearDiscovery(record.nearDiscovery) })
  })
}

function readExistingAccount(
  walletId: unknown,
  accountId: unknown
): { readonly walletId: string; readonly accountId: string } | null {
  if (walletId === undefined && accountId === undefined) return null
  if (
    typeof walletId !== 'string' ||
    typeof accountId !== 'string' ||
    walletId.length === 0 ||
    accountId.length === 0 ||
    walletId.trim() !== walletId ||
    accountId.trim() !== accountId
  ) {
    throw new Error('Private-key preview response is invalid')
  }
  return { walletId, accountId }
}

function parseNearDiscovery(value: unknown): PrivateKeyNearDiscoveryPreview {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Private-key preview response is invalid')
  }
  const record = value as Record<string, unknown>
  if (
    (record.nearKeyType !== 'ed25519' && record.nearKeyType !== 'ml-dsa-65') ||
    (record.implicitAccountId !== null && typeof record.implicitAccountId !== 'string') ||
    typeof record.truncated !== 'boolean' ||
    !Array.isArray(record.accounts) ||
    record.accounts.length > 32
  ) {
    throw new Error('Private-key preview response is invalid')
  }
  const namedLookup = record.namedLookup
  if (namedLookup !== 'ready' && namedLookup !== 'unavailable') {
    throw new Error('Private-key preview response is invalid')
  }
  const accounts = record.accounts.map(item => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error('Private-key preview response is invalid')
    }
    const account = item as Record<string, unknown>
    if (
      typeof account.accountId !== 'string' ||
      (account.kind !== 'named' && account.kind !== 'implicit') ||
      (account.balanceYocto !== null && typeof account.balanceYocto !== 'string') ||
      !Array.isArray(account.keySchemes) ||
      account.keySchemes.some(scheme => scheme !== 'ed25519' && scheme !== 'ml-dsa-65') ||
      typeof account.fullAccess !== 'boolean' ||
      typeof account.alreadyImported !== 'boolean'
    ) {
      throw new Error('Private-key preview response is invalid')
    }
    const existing = readExistingAccount(account.existingWalletId, account.existingAccountId)
    return Object.freeze({
      accountId: account.accountId,
      kind: account.kind,
      balanceYocto: account.balanceYocto,
      keySchemes: Object.freeze(account.keySchemes),
      fullAccess: account.fullAccess,
      alreadyImported: account.alreadyImported,
      ...(existing === null
        ? {}
        : { existingWalletId: existing.walletId, existingAccountId: existing.accountId })
    })
  })
  return Object.freeze({
    nearKeyType: record.nearKeyType,
    implicitAccountId: record.implicitAccountId,
    truncated: record.truncated,
    namedLookup,
    accounts: Object.freeze(accounts)
  })
}
