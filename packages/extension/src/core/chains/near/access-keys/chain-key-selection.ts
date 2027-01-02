import { sameNearChainPublicKey } from './chain-public-key'
import { nearAccessKeySignerCanSign } from './revoke-policy'
import type { NearAccessKeyRecord, NearAccessKeyScheme, NearChainAccessKey } from './model'

export function chainListsKey(keys: readonly NearChainAccessKey[], publicKey: string): boolean {
  return keys.some(key => sameNearChainPublicKey(key.publicKey, publicKey))
}

export function chainHasFullAccess(
  keys: readonly NearChainAccessKey[],
  publicKey: string
): boolean {
  return keys.some(
    key => key.permission === 'full-access' && sameNearChainPublicKey(key.publicKey, publicKey)
  )
}

export function rankNearSignableFullAccessKeys(
  records: readonly NearAccessKeyRecord[],
  chainKeys: readonly NearChainAccessKey[]
): NearAccessKeyRecord[] {
  return records
    .filter(
      record =>
        nearAccessKeySignerCanSign(record.signer) && chainHasFullAccess(chainKeys, record.publicKey)
    )
    .sort(compareNearAutoPrimary)
}

function compareNearAutoPrimary(left: NearAccessKeyRecord, right: NearAccessKeyRecord): number {
  const scheme = autoPrimarySchemeRank(left.scheme) - autoPrimarySchemeRank(right.scheme)
  if (scheme !== 0) return scheme
  const added = compareAddedAt(left.addedAt, right.addedAt)
  if (added !== 0) return added
  if (left.publicKey < right.publicKey) return -1
  if (left.publicKey > right.publicKey) return 1
  return 0
}

function autoPrimarySchemeRank(scheme: NearAccessKeyScheme): number {
  switch (scheme) {
    case 'ml-dsa-65':
      return 0
    case 'ed25519':
      return 1
  }
}

function compareAddedAt(left: number | undefined, right: number | undefined): number {
  if (left === undefined && right === undefined) return 0
  if (left === undefined) return 1
  if (right === undefined) return -1
  return left - right
}
