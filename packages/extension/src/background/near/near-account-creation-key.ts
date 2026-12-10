import type { Account, Address, ChainAccount } from '@/core/accounts/domain'
import { nearPublicKeyFromImplicitAccountId } from '@/core/chains/near/identifiers'
import { parseNearAnyPublicKey } from '@/core/chains/near/keys/public-key'
import type { KeyDomain } from '@/core/keyring/domain'
import type { NearAccessKeyRecord, NearAccessKeySigner } from '@/core/chains/near/access-keys'
import type { NearAccountCreationKind } from '@/infrastructure/chains/near/account-creation'

export const NEAR_MAINNET_CHAIN_ID = 'near:mainnet'

export class NearAccountCreationVaultError extends Error {
  readonly status: 'unsupported' | 'unavailable'

  constructor(status: 'unsupported' | 'unavailable') {
    super(status)
    this.name = 'NearAccountCreationVaultError'
    this.status = status
  }
}

export interface NearAccountCreationKey {
  readonly scheme: 'ed25519' | 'ml-dsa-65'
  readonly publicKey: string
  readonly signer: NearAccessKeySigner
}

export interface NearAccountCreationKeyMaterial {
  readonly accountIndex: number
  readonly keys: readonly NearAccountCreationKey[]
  readonly implicitAddress: string
  readonly privateExecutionAddress: string | null
}

export interface NearAccountCreationSnapshot {
  readonly keyDomains: readonly KeyDomain[]
  readonly accounts: readonly Account[]
  readonly chainAccounts: readonly ChainAccount[]
  readonly addresses: readonly Address[]
}

export function selectNearAccountCreationKey(input: {
  readonly snapshot: NearAccountCreationSnapshot
  readonly walletId: string
  readonly accountId: string
  readonly kind: NearAccountCreationKind
  readonly records: readonly NearAccessKeyRecord[]
  readonly privateExecutionAddress: string | null
}): NearAccountCreationKeyMaterial {
  const keyDomain = input.snapshot.keyDomains.find(item => item.id === input.walletId)
  const account = input.snapshot.accounts.find(
    item => item.keyDomainId === input.walletId && item.id === input.accountId
  )
  if (!keyDomain || !account) throw new NearAccountCreationVaultError('unsupported')
  if (keyDomain.source.kind !== 'software' || !supportedAccountIndex(account.accountIndex)) {
    throw new NearAccountCreationVaultError('unsupported')
  }
  if (input.kind === 'implicit' && account.accountIndex !== 0) {
    throw new NearAccountCreationVaultError('unsupported')
  }
  const chainAccounts = input.snapshot.chainAccounts.filter(
    item =>
      item.scope.keyDomainId === input.walletId &&
      item.scope.accountId === input.accountId &&
      item.scope.chainId === NEAR_MAINNET_CHAIN_ID
  )
  if (chainAccounts.length !== 1) throw new NearAccountCreationVaultError('unavailable')
  const chainAccount = chainAccounts[0]
  const implicitAddresses = input.snapshot.addresses.filter(
    item =>
      item.chainAccountId === chainAccount.id &&
      item.scheme === 'near' &&
      /^[0-9a-f]{64}$/.test(item.value)
  )
  const derived = implicitAddresses.filter(item => item.derivation !== undefined)
  const implicit =
    derived.length === 1
      ? derived[0]
      : implicitAddresses.length === 1
        ? implicitAddresses[0]
        : undefined
  if (!implicit) throw new NearAccountCreationVaultError('unavailable')
  let ed25519PublicKey: string
  try {
    ed25519PublicKey = nearPublicKeyFromImplicitAccountId(implicit.value)
  } catch {
    throw new NearAccountCreationVaultError('unavailable')
  }
  const scopedRecords = input.records.filter(
    record =>
      record.walletId === input.walletId &&
      record.accountId === input.accountId &&
      record.chainId === NEAR_MAINNET_CHAIN_ID
  )
  const ed25519Key = Object.freeze({
    scheme: 'ed25519' as const,
    publicKey: ed25519PublicKey,
    signer: Object.freeze({ kind: 'account' as const })
  })
  if (input.kind === 'implicit') {
    return Object.freeze({
      accountIndex: account.accountIndex,
      keys: Object.freeze([ed25519Key]),
      implicitAddress: implicit.value,
      privateExecutionAddress: input.privateExecutionAddress
    })
  }
  const mlDsaRecords = scopedRecords.filter(record => record.scheme === 'ml-dsa-65')
  if (mlDsaRecords.length > 1) throw new NearAccountCreationVaultError('unavailable')
  const keys: NearAccountCreationKey[] = [ed25519Key]
  if (mlDsaRecords.length === 1) {
    const record = mlDsaRecords[0]
    if (!record) throw new NearAccountCreationVaultError('unavailable')
    if (record.signer.kind !== 'account' && record.signer.kind !== 'wallet-seed') {
      throw new NearAccountCreationVaultError('unsupported')
    }
    if (
      record.signer.kind === 'wallet-seed' &&
      record.signer.accountIndex !== account.accountIndex
    ) {
      throw new NearAccountCreationVaultError('unavailable')
    }
    let publicKey: string
    try {
      const parsed = parseNearAnyPublicKey(record.publicKey)
      if (parsed.scheme !== 'ml-dsa-65') throw new Error('NEAR ML-DSA public key is invalid')
      publicKey = parsed.publicKey
    } catch {
      throw new NearAccountCreationVaultError('unavailable')
    }
    keys.push(
      Object.freeze({
        scheme: 'ml-dsa-65',
        publicKey,
        signer: copySigner(record.signer)
      })
    )
  }
  return Object.freeze({
    accountIndex: account.accountIndex,
    keys: Object.freeze(keys),
    implicitAddress: implicit.value,
    privateExecutionAddress: input.privateExecutionAddress
  })
}

function supportedAccountIndex(accountIndex: number): boolean {
  return Number.isSafeInteger(accountIndex) && accountIndex >= 0 && accountIndex < 2 ** 31
}

function copySigner(signer: NearAccessKeySigner): NearAccessKeySigner {
  if (signer.kind === 'account') return Object.freeze({ kind: 'account' })
  if (signer.kind === 'wallet-seed') {
    return Object.freeze({ kind: 'wallet-seed', accountIndex: signer.accountIndex })
  }
  throw new NearAccountCreationVaultError('unsupported')
}
