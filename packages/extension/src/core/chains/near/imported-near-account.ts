export interface ImportedNearAccountOwner {
  readonly walletId: string
  readonly accountId: string
}

export interface LiveNearAccountRecord {
  readonly walletId: string
  readonly accountId: string
  readonly nearIdentity: string | null
}

export interface NearAccountPinSelection {
  readonly walletId: string
  readonly accountId: string
  readonly address: string
}

export interface ImportedNearAccountIndex {
  readonly owners: ReadonlyMap<string, ImportedNearAccountOwner>
  readonly orphanPins: readonly ImportedNearAccountOwner[]
}

export interface NearEd25519PrivateKeyHoldInput {
  readonly keyDomains: readonly {
    readonly id: string
    readonly source: {
      readonly kind: string
      readonly chainFamily?: string
      readonly nearKeyType?: string
    }
  }[]
  readonly chainAccounts: readonly {
    readonly id: string
    readonly scope: {
      readonly keyDomainId: string
      readonly accountId: string
    }
  }[]
  readonly addresses: readonly {
    readonly chainAccountId: string
    readonly scheme: string
    readonly value: string
  }[]
  readonly pins: readonly {
    readonly walletId: string
    readonly accountId: string
    readonly implicitAddress: string | null
  }[]
}

export function liveNearAccountsFromSnapshot(
  snapshot: {
    readonly accounts: readonly {
      readonly id: string
      readonly keyDomainId: string
    }[]
    readonly chainAccounts: readonly {
      readonly scope: {
        readonly keyDomainId: string
        readonly accountId: string
        readonly chainId: string
      }
      readonly identity: { readonly kind: string; readonly value: string }
    }[]
  },
  nearChainId: string
): readonly LiveNearAccountRecord[] {
  return snapshot.accounts.map(account => {
    const chainAccount = snapshot.chainAccounts.find(
      item =>
        item.scope.keyDomainId === account.keyDomainId &&
        item.scope.accountId === account.id &&
        item.scope.chainId === nearChainId &&
        item.identity.kind === 'account-identifier'
    )
    return {
      walletId: account.keyDomainId,
      accountId: account.id,
      nearIdentity: chainAccount?.identity.value ?? null
    }
  })
}

// A pin address is the account the user selected. The implicit address kept
// beside it belongs to the same key and is not a second imported account.
export function indexImportedNearAccounts(input: {
  readonly liveAccounts: readonly LiveNearAccountRecord[]
  readonly pins: readonly NearAccountPinSelection[]
  readonly exclude?: { readonly walletId: string; readonly accountId: string } | null
}): ImportedNearAccountIndex {
  const excluded = input.exclude ? scopeKey(input.exclude) : null
  const live = input.liveAccounts.filter(account => scopeKey(account) !== excluded)
  const liveKeys = new Set(live.map(account => scopeKey(account)))
  const pinByScope = new Map<string, NearAccountPinSelection>()
  const orphanPins: ImportedNearAccountOwner[] = []
  for (const pin of input.pins) {
    const key = scopeKey(pin)
    if (key === excluded) continue
    if (!liveKeys.has(key)) {
      orphanPins.push({ walletId: pin.walletId, accountId: pin.accountId })
      continue
    }
    pinByScope.set(key, pin)
  }
  const owners = new Map<string, ImportedNearAccountOwner>()
  for (const account of live) {
    const pin = pinByScope.get(scopeKey(account))
    const nearAccountId = pin?.address ?? account.nearIdentity
    if (nearAccountId === null || nearAccountId.length === 0 || owners.has(nearAccountId)) continue
    owners.set(nearAccountId, { walletId: account.walletId, accountId: account.accountId })
  }
  return { owners, orphanPins }
}

export function preferredImportedNearAccount(input: {
  readonly namedAccountIds: readonly string[]
  readonly implicitAddress: string
  readonly owners: ReadonlyMap<string, ImportedNearAccountOwner>
}): ImportedNearAccountOwner | null {
  for (const accountId of input.namedAccountIds) {
    if (accountId === input.implicitAddress) continue
    const owner = input.owners.get(accountId)
    if (owner) return owner
  }
  return input.owners.get(input.implicitAddress) ?? null
}

export function listedNearAccountForWallet(input: {
  readonly walletId: string
  readonly namedAccountIds: readonly string[]
  readonly boundImplicitAccountIds: readonly string[]
  readonly implicitAddress: string
  readonly owners: ReadonlyMap<string, ImportedNearAccountOwner>
}): string | null {
  const owned = (nearAccountId: string) =>
    input.owners.get(nearAccountId)?.walletId === input.walletId
  for (const accountId of input.namedAccountIds) {
    if (accountId !== input.implicitAddress && owned(accountId)) return accountId
  }
  for (const accountId of input.boundImplicitAccountIds) {
    if (accountId !== input.implicitAddress && owned(accountId)) return accountId
  }
  return owned(input.implicitAddress) ? input.implicitAddress : null
}

const NEAR_IMPLICIT_ADDRESS = /^[0-9a-f]{64}$/

export function nearAccountIdOwnedByWallet(
  owners: ReadonlyMap<string, ImportedNearAccountOwner>,
  walletId: string
): string | null {
  let implicit: string | null = null
  for (const [nearAccountId, owner] of owners) {
    if (owner.walletId !== walletId) continue
    if (NEAR_IMPLICIT_ADDRESS.test(nearAccountId)) {
      implicit ??= nearAccountId
      continue
    }
    return nearAccountId
  }
  return implicit
}

export function implicitAddressHeldByNearEd25519PrivateKey(
  implicitAddress: string,
  input: NearEd25519PrivateKeyHoldInput
): boolean {
  if (!NEAR_IMPLICIT_ADDRESS.test(implicitAddress)) return false
  for (const domain of input.keyDomains) {
    const source = domain.source
    if (source.kind !== 'private-key' || source.chainFamily !== 'near') continue
    if (source.nearKeyType === 'ml-dsa-65') continue
    const chainAccountIds = new Set<string>()
    const accountIds = new Set<string>()
    for (const account of input.chainAccounts) {
      if (account.scope.keyDomainId !== domain.id) continue
      chainAccountIds.add(account.id)
      accountIds.add(account.scope.accountId)
    }
    const addressHeld = input.addresses.some(
      address =>
        address.scheme === 'near' &&
        chainAccountIds.has(address.chainAccountId) &&
        address.value === implicitAddress
    )
    if (addressHeld) return true
    const pinHeld = input.pins.some(
      pin =>
        pin.walletId === domain.id &&
        pin.implicitAddress === implicitAddress &&
        accountIds.has(pin.accountId)
    )
    if (pinHeld) return true
  }
  return false
}

function scopeKey(scope: { readonly walletId: string; readonly accountId: string }): string {
  return `${scope.walletId}\0${scope.accountId}`
}
