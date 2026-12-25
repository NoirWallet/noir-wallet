import type { NearAddKeyWalletKind } from './add-options'
import type { NearChainPublicKey } from './chain-public-key'
import { readNearChainPublicKey } from './chain-public-key'
import type {
  NearAccessKeyRecord,
  NearAccessKeyScope,
  NearChainAccessKey,
  NearChainAccessKeyPermission
} from './model'
import { parseNearAccessKeyScope } from './model'
import type {
  NearAccessKeyManagement,
  NearAccessKeyRevokeDecision,
  NearAccessKeyRevokeTarget,
  NearOnChainFullAccessKey
} from './revoke-policy'
import { nearAccessKeyRevokeDecision, nearAccessKeySignerCanSign } from './revoke-policy'

export type NearAccessKeyActionName = 'set-primary' | 'export' | 'revoke'

export interface NearAccessKeyView extends NearAccessKeyRevokeTarget {
  readonly localRecord: NearAccessKeyRecord | null
  readonly actions: readonly NearAccessKeyActionName[]
  readonly revoke: NearAccessKeyRevokeDecision
}

interface ListedAccessKey extends NearAccessKeyRevokeTarget {
  readonly record: NearAccessKeyRecord | null
}

interface CollapsedChainKey {
  readonly key: NearChainPublicKey
  readonly permission: NearChainAccessKeyPermission
}

export function mergeNearAccessKeyViews(input: {
  readonly scope: NearAccessKeyScope
  readonly records: readonly NearAccessKeyRecord[]
  readonly chainKeys: readonly NearChainAccessKey[]
  readonly primaryPublicKey: string | null
  readonly management: NearAccessKeyManagement
  readonly walletKind: NearAddKeyWalletKind
  readonly vaultPublicKey: string | null
}): readonly NearAccessKeyView[] {
  const scope = parseNearAccessKeyScope(input.scope)
  const management = readManagement(input.management)
  const walletKind = readWalletKind(input.walletKind)
  if (input.vaultPublicKey !== null && typeof input.vaultPublicKey !== 'string') {
    throw new Error('NEAR access key vault public key is invalid')
  }
  if (input.primaryPublicKey !== null && typeof input.primaryPublicKey !== 'string') {
    throw new Error('NEAR access key primary is invalid')
  }
  if (!Array.isArray(input.records)) throw new Error('NEAR access key records must be a list')
  const records = input.records.filter(record => sameScope(record, scope))
  const matched = new Set<NearAccessKeyRecord>()
  const listed: ListedAccessKey[] = []
  for (const entry of collapseChainKeys(input.chainKeys)) {
    const record = takeRecord(records, entry.key, matched)
    listed.push(listChainEntry(entry, record, input.primaryPublicKey))
  }
  for (const record of records) {
    if (matched.has(record)) continue
    listed.push(listLocalRecord(record, input.primaryPublicKey))
  }
  const onChainFullAccessKeys: readonly NearOnChainFullAccessKey[] = Object.freeze(
    listed
      .filter(key => key.permission === 'full-access' && key.presence !== 'not-added')
      .map(key => Object.freeze({ publicKey: key.publicKey, signer: key.signer }))
  )
  return Object.freeze(
    listed.map(key => {
      const revoke = nearAccessKeyRevokeDecision({
        management,
        walletKind,
        vaultPublicKey: input.vaultPublicKey,
        target: key,
        onChainFullAccessKeys
      })
      return Object.freeze({
        scheme: key.scheme,
        publicKey: key.publicKey,
        permission: key.permission,
        presence: key.presence,
        primary: key.primary,
        signer: key.signer,
        localRecord: key.record,
        actions: actionsFor(key, revoke),
        revoke
      })
    })
  )
}

function listChainEntry(
  entry: CollapsedChainKey,
  record: NearAccessKeyRecord | null,
  primaryPublicKey: string | null
): ListedAccessKey {
  const publicKey = record?.publicKey ?? entry.key.publicKey
  const publicKeyHash = hashOf(entry.key, record)
  return {
    scheme: schemeOf(entry.key),
    publicKey,
    permission: entry.permission,
    presence: record ? 'on-chain' : 'not-on-device',
    primary: isPrimary(publicKey, publicKeyHash, primaryPublicKey),
    signer: record?.signer ?? null,
    record
  }
}

function listLocalRecord(
  record: NearAccessKeyRecord,
  primaryPublicKey: string | null
): ListedAccessKey {
  const publicKeyHash = record.scheme === 'ml-dsa-65' ? record.publicKeyHash : null
  return {
    scheme: record.scheme,
    publicKey: record.publicKey,
    permission: 'full-access',
    presence: 'not-added',
    primary: isPrimary(record.publicKey, publicKeyHash, primaryPublicKey),
    signer: record.signer,
    record
  }
}

function actionsFor(
  key: ListedAccessKey,
  revoke: NearAccessKeyRevokeDecision
): readonly NearAccessKeyActionName[] {
  if (key.permission !== 'full-access') return Object.freeze([])
  const actions: NearAccessKeyActionName[] = []
  if (nearAccessKeySignerCanSign(key.signer) && !key.primary) actions.push('set-primary')
  if (nearAccessKeySignerCanSign(key.signer)) actions.push('export')
  if (revoke.allowed) actions.push('revoke')
  return Object.freeze(actions)
}

function collapseChainKeys(keys: readonly NearChainAccessKey[]): readonly CollapsedChainKey[] {
  if (!Array.isArray(keys)) throw new Error('NEAR chain access keys must be a list')
  const collapsed = new Map<string, CollapsedChainKey>()
  for (const entry of keys) {
    const next = readChainEntry(entry)
    const identity = chainIdentity(next.key)
    const current = collapsed.get(identity)
    if (!current) {
      collapsed.set(identity, next)
      continue
    }
    const permission: NearChainAccessKeyPermission =
      current.permission === 'full-access' || next.permission === 'full-access'
        ? 'full-access'
        : 'function-call'
    collapsed.set(
      identity,
      Object.freeze({
        key: preferFullMlDsaKey(current.key, next.key),
        permission
      })
    )
  }
  return [...collapsed.values()]
}

function readChainEntry(value: NearChainAccessKey): CollapsedChainKey {
  if (typeof value !== 'object' || value === null) {
    throw new Error('NEAR chain access key is invalid')
  }
  const permission = value.permission
  if (permission !== 'full-access' && permission !== 'function-call') {
    throw new Error('NEAR chain access key permission is invalid')
  }
  return Object.freeze({
    key: readNearChainPublicKey(value.publicKey),
    permission
  })
}

function takeRecord(
  records: readonly NearAccessKeyRecord[],
  key: NearChainPublicKey,
  matched: Set<NearAccessKeyRecord>
): NearAccessKeyRecord | null {
  const record = records.find(item => !matched.has(item) && matchesRecord(item, key)) ?? null
  if (record) matched.add(record)
  return record
}

function matchesRecord(record: NearAccessKeyRecord, key: NearChainPublicKey): boolean {
  if (key.form === 'ed25519' || key.form === 'secp256k1') return record.publicKey === key.publicKey
  if (record.scheme !== 'ml-dsa-65') return false
  if (key.form === 'ml-dsa-65-hash') return record.publicKeyHash === key.publicKey
  return record.publicKey === key.publicKey || record.publicKeyHash === key.publicKeyHash
}

function schemeOf(key: NearChainPublicKey): ListedAccessKey['scheme'] {
  if (key.form === 'ml-dsa-65' || key.form === 'ml-dsa-65-hash') return 'ml-dsa-65'
  return key.form
}

function hashOf(key: NearChainPublicKey, record: NearAccessKeyRecord | null): string | null {
  if (key.form === 'ml-dsa-65') return key.publicKeyHash
  if (key.form === 'ml-dsa-65-hash') return key.publicKey
  return record?.scheme === 'ml-dsa-65' ? record.publicKeyHash : null
}

function isPrimary(
  publicKey: string,
  publicKeyHash: string | null,
  primaryPublicKey: string | null
): boolean {
  if (primaryPublicKey === null) return false
  return primaryPublicKey === publicKey || primaryPublicKey === publicKeyHash
}

function chainIdentity(key: NearChainPublicKey): string {
  if (key.form === 'ml-dsa-65') return `ml-dsa-65:${key.publicKeyHash}`
  if (key.form === 'ml-dsa-65-hash') return `ml-dsa-65:${key.publicKey}`
  return `${key.form}:${key.publicKey}`
}

function preferFullMlDsaKey(
  current: NearChainPublicKey,
  next: NearChainPublicKey
): NearChainPublicKey {
  if (current.form === 'ml-dsa-65-hash' && next.form === 'ml-dsa-65') return next
  return current
}

function sameScope(record: NearAccessKeyRecord, scope: NearAccessKeyScope): boolean {
  return (
    record.walletId === scope.walletId &&
    record.accountId === scope.accountId &&
    record.chainId === scope.chainId
  )
}

function readManagement(value: NearAccessKeyManagement): NearAccessKeyManagement {
  switch (value) {
    case 'software':
    case 'hardware':
    case 'pea':
      return value
    default: {
      const unexpected: never = value
      throw new Error(`NEAR access key management is invalid: ${String(unexpected)}`)
    }
  }
}

function readWalletKind(value: NearAddKeyWalletKind): NearAddKeyWalletKind {
  switch (value) {
    case 'mnemonic-24':
    case 'mnemonic-12':
    case 'private-key':
    case 'hardware':
    case 'pea':
      return value
    default: {
      const unexpected: never = value
      throw new Error(`NEAR access key wallet kind is invalid: ${String(unexpected)}`)
    }
  }
}
