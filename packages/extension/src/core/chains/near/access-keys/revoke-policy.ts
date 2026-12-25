import type { NearAddKeyWalletKind } from './add-options'
import { sameNearChainPublicKey } from './chain-public-key'
import type {
  NearAccessKeyPresence,
  NearAccessKeySigner,
  NearAccessKeyViewScheme,
  NearChainAccessKeyPermission
} from './model'

export type NearAccessKeyManagement = 'software' | 'hardware' | 'pea'

export type NearAccessKeyRevokeReason =
  | 'primary'
  | 'no-remaining-signable-key'
  | 'hash-only'
  | 'not-on-chain'
  | 'function-call'
  | 'unsupported-key'
  | 'hardware'
  | 'pea'
  | 'imported-key'

export type NearAccessKeyRevokeDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: NearAccessKeyRevokeReason }

export interface NearAccessKeyRevokeTarget {
  readonly scheme: NearAccessKeyViewScheme
  readonly publicKey: string
  readonly permission: NearChainAccessKeyPermission
  readonly presence: NearAccessKeyPresence
  readonly primary: boolean
  readonly signer: NearAccessKeySigner | null
}

export interface NearOnChainFullAccessKey {
  readonly publicKey: string
  readonly signer: NearAccessKeySigner | null
}

export function nearAccessKeySignerCanSign(signer: NearAccessKeySigner | null): boolean {
  if (signer === null) return false
  switch (signer.kind) {
    case 'account':
    case 'wallet-seed':
    case 'attached-key':
      return true
    case 'mnemonic-vault':
    case 'hardware':
      return false
    default: {
      const unexpected: never = signer
      throw new Error(`Unexpected NEAR access key signer ${String(unexpected)}`)
    }
  }
}

export function nearAccessKeyRevokeDecision(input: {
  readonly management: NearAccessKeyManagement
  readonly walletKind: NearAddKeyWalletKind
  readonly vaultPublicKey: string | null
  readonly target: NearAccessKeyRevokeTarget
  readonly onChainFullAccessKeys: readonly NearOnChainFullAccessKey[]
}): NearAccessKeyRevokeDecision {
  if (input.management === 'hardware') return refused('hardware')
  if (input.management === 'pea') return refused('pea')
  if (input.target.permission === 'function-call') return refused('function-call')
  if (input.target.presence === 'not-added') return refused('not-on-chain')
  if (input.target.scheme === 'secp256k1') return refused('unsupported-key')
  if (isImportedParentKey(input.walletKind, input.target, input.vaultPublicKey)) {
    return refused('imported-key')
  }
  if (input.target.primary) return refused('primary')
  const remaining = input.onChainFullAccessKeys.filter(
    key => key.publicKey !== input.target.publicKey && nearAccessKeySignerCanSign(key.signer)
  )
  if (remaining.length === 0) return refused('no-remaining-signable-key')
  return Object.freeze({ allowed: true })
}

function isImportedParentKey(
  walletKind: NearAddKeyWalletKind,
  target: NearAccessKeyRevokeTarget,
  vaultPublicKey: string | null
): boolean {
  if (walletKind !== 'private-key') return false
  if (target.signer?.kind === 'account') return true
  return vaultPublicKey !== null && sameNearChainPublicKey(target.publicKey, vaultPublicKey)
}

function refused(reason: NearAccessKeyRevokeReason): NearAccessKeyRevokeDecision {
  return Object.freeze({ allowed: false, reason })
}
