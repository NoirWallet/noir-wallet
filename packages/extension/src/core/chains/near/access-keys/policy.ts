/**
 * The primary record is the signer for that wallet account and chain.
 * With no primary, a software or hardware wallet uses its ed25519 account key.
 * A private-key vault uses nearKeyType from its session when the session names one,
 * then the vault public metadata, then ed25519.
 */
import { parseRawSessionInfo } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import { deviceOperations } from '@/core/keyring/domain/hardware-capabilities'
import {
  assertExactKeys,
  parseNearAccessKeyScheme,
  parseNearSchemePublicKey,
  readPlainRecord,
  type NearAccessKeyRecord,
  type NearAccessKeyScheme,
  type NearAccessKeySigner,
  type NearResolvedSigner,
  type NearWalletKey
} from './model'

export function assertPersistableNearAccessKey(record: NearAccessKeyRecord): void {
  switch (record.signer.kind) {
    case 'account':
    case 'wallet-seed':
    case 'attached-key':
      return
    case 'mnemonic-vault':
      throw new Error('NEAR access key signer is not stored in this version')
    case 'hardware':
      if (
        !deviceOperations(record.signer.vendor, 'near')?.accessKey ||
        record.scheme !== 'ed25519'
      ) {
        throw new Error('NEAR access key signer is not stored in this version')
      }
      return
    default: {
      const unexpected: never = record.signer
      throw new Error(`Unexpected NEAR access key signer ${String(unexpected)}`)
    }
  }
}

export function selectNearSigner(
  record: NearAccessKeyRecord | null,
  wallet: unknown
): NearResolvedSigner {
  if (record) {
    return Object.freeze({
      scheme: record.scheme,
      signer: record.signer,
      publicKey: record.publicKey
    })
  }
  if (wallet === undefined) throw new Error('NEAR wallet key is required')
  const parsed = parseNearWalletKey(wallet)
  if (parsed.kind !== 'private-key') {
    return accountSigner('ed25519', parsed.ed25519PublicKey)
  }
  const scheme = privateKeyScheme(parsed)
  if (scheme === 'ed25519') {
    if (parsed.ed25519PublicKey === undefined) {
      throw new Error('ed25519 NEAR wallet public key is required')
    }
    return accountSigner(scheme, parsed.ed25519PublicKey)
  }
  if (parsed.mlDsaPublicKey === undefined) {
    throw new Error('ML-DSA NEAR private-key public key is required')
  }
  return accountSigner(scheme, parsed.mlDsaPublicKey)
}

function accountSigner(scheme: NearAccessKeyScheme, publicKey: string): NearResolvedSigner {
  const signer: NearAccessKeySigner = Object.freeze({ kind: 'account' })
  return Object.freeze({ scheme, signer, publicKey })
}

function privateKeyScheme(
  wallet: Extract<NearWalletKey, { kind: 'private-key' }>
): NearAccessKeyScheme {
  if (wallet.session !== undefined) {
    const session = parseRawSessionInfo(wallet.session)
    if (session.kind !== 'private_key' || session.chainFamily !== 'near') {
      throw new Error('NEAR private-key session is required')
    }
    if (session.nearKeyType !== undefined) return session.nearKeyType
  }
  return wallet.nearKeyType ?? 'ed25519'
}

function parseNearWalletKey(value: unknown): NearWalletKey {
  const record = readPlainRecord(value, 'NEAR wallet key')
  if (record.kind === 'software' || record.kind === 'hardware') {
    assertExactKeys(record, ['kind', 'ed25519PublicKey'], 'NEAR wallet key')
    return Object.freeze({
      kind: record.kind,
      ed25519PublicKey: parseNearSchemePublicKey('ed25519', record.ed25519PublicKey)
    })
  }
  if (record.kind === 'private-key') {
    assertExactKeys(record, ['kind'], 'NEAR wallet key', [
      'ed25519PublicKey',
      'session',
      'nearKeyType',
      'mlDsaPublicKey'
    ])
    return Object.freeze({
      kind: 'private-key',
      ...(record.ed25519PublicKey === undefined
        ? {}
        : { ed25519PublicKey: parseNearSchemePublicKey('ed25519', record.ed25519PublicKey) }),
      ...(record.session === undefined ? {} : { session: record.session }),
      ...(record.nearKeyType === undefined
        ? {}
        : { nearKeyType: parseNearAccessKeyScheme(record.nearKeyType) }),
      ...(record.mlDsaPublicKey === undefined
        ? {}
        : { mlDsaPublicKey: parseNearSchemePublicKey('ml-dsa-65', record.mlDsaPublicKey) })
    })
  }
  throw new Error('NEAR wallet key kind is invalid')
}
