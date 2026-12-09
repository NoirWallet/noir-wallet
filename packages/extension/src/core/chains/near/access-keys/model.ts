/**
 * One NEAR full-access key for a wallet account on one chain.
 * publicKeyHash is stored only for ml-dsa-65.
 * addedAt is stored after Full Access is confirmed. This module does not call RPC.
 * mnemonic-vault and hardware remain valid signer kinds for a later period.
 */
import { parseNearAccountId, parseNearPublicKey } from '../identifiers'

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const ED25519_PUBLIC_KEY_PREFIX = 'ed25519:'
const ML_DSA_65_PUBLIC_KEY_PREFIX = 'ml-dsa-65:'
const ML_DSA_65_PUBLIC_KEY_HASH_PREFIX = 'ml-dsa-65-hash:'
const ML_DSA_65_PUBLIC_KEY_BYTES = 1952
const ML_DSA_65_PUBLIC_KEY_HASH_BYTES = 32

export type NearAccessKeyScheme = 'ed25519' | 'ml-dsa-65'
export type NearAccessKeyChainId = 'near:mainnet' | 'near:testnet'

export type NearAccessKeySigner =
  | { readonly kind: 'account' }
  | { readonly kind: 'wallet-seed'; readonly accountIndex: number }
  | {
      readonly kind: 'mnemonic-vault'
      readonly recordId: string
      readonly wordCount: 12 | 24
    }
  | {
      readonly kind: 'hardware'
      readonly vendor: 'ledger' | 'keystone'
      readonly derivationPath: string
    }

type NearAccessKeyRecordBase = {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: NearAccessKeyChainId
  readonly nearAccountId: string
  readonly signer: NearAccessKeySigner
  readonly addedAt?: number
}

export type NearAccessKeyRecord = NearAccessKeyRecordBase &
  (
    | { readonly scheme: 'ed25519'; readonly publicKey: string }
    | {
        readonly scheme: 'ml-dsa-65'
        readonly publicKey: string
        readonly publicKeyHash: string
      }
  )

export interface NearAccessKeyScope {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: NearAccessKeyChainId
}

export interface NearResolvedSigner {
  readonly scheme: NearAccessKeyScheme
  readonly signer: NearAccessKeySigner
  readonly publicKey: string
}

export type NearWalletKey =
  | {
      readonly kind: 'software' | 'hardware'
      readonly ed25519PublicKey: string
    }
  | {
      readonly kind: 'private-key'
      readonly ed25519PublicKey?: string
      readonly session?: unknown
      readonly nearKeyType?: NearAccessKeyScheme
      readonly mlDsaPublicKey?: string
    }

export function parseNearAccessKeyChainId(value: unknown): NearAccessKeyChainId {
  if (value !== 'near:mainnet' && value !== 'near:testnet') {
    throw new Error('NEAR access key chainId is invalid')
  }
  return value
}

export function parseNearAccessKeyScheme(value: unknown): NearAccessKeyScheme {
  if (value !== 'ed25519' && value !== 'ml-dsa-65') {
    throw new Error('NEAR access key scheme is invalid')
  }
  return value
}

export function parseNearAccessKeyOwner(
  walletId: unknown,
  accountId: unknown
): { readonly walletId: string; readonly accountId: string } {
  return Object.freeze({
    walletId: parseBoundedString(walletId, 'NEAR access key walletId', 512),
    accountId: parseBoundedString(accountId, 'NEAR access key accountId', 512)
  })
}

export function parseNearAccessKeyScope(value: unknown): NearAccessKeyScope {
  const record = readPlainRecord(value, 'NEAR access key scope')
  assertExactKeys(record, ['walletId', 'accountId', 'chainId'], 'NEAR access key scope')
  return Object.freeze({
    ...parseNearAccessKeyOwner(record.walletId, record.accountId),
    chainId: parseNearAccessKeyChainId(record.chainId)
  })
}

export function parseNearAccessKeyRecord(value: unknown): NearAccessKeyRecord {
  const record = readPlainRecord(value, 'NEAR access key record')
  assertExactKeys(
    record,
    ['walletId', 'accountId', 'chainId', 'nearAccountId', 'scheme', 'publicKey', 'signer'],
    'NEAR access key record',
    ['publicKeyHash', 'addedAt']
  )
  const scheme = parseNearAccessKeyScheme(record.scheme)
  const key = parseKeyMaterial(scheme, record.publicKey, publicKeyHashField(record))
  const addedAt = parseAddedAt(record)
  const owner = {
    ...parseNearAccessKeyOwner(record.walletId, record.accountId),
    chainId: parseNearAccessKeyChainId(record.chainId),
    nearAccountId: parseNearAccountId(record.nearAccountId, 'NEAR access key account')
  }
  const signer = parseSigner(record.signer, scheme)
  if (key.scheme === 'ed25519') {
    return Object.freeze({
      ...owner,
      scheme: key.scheme,
      publicKey: key.publicKey,
      signer,
      ...(addedAt === undefined ? {} : { addedAt })
    })
  }
  return Object.freeze({
    ...owner,
    scheme: key.scheme,
    publicKey: key.publicKey,
    publicKeyHash: key.publicKeyHash,
    signer,
    ...(addedAt === undefined ? {} : { addedAt })
  })
}

export function parseNearSchemePublicKey(scheme: NearAccessKeyScheme, value: unknown): string {
  if (scheme === 'ed25519') return parseEd25519PublicKey(value, 'NEAR wallet public key')
  return parseMlDsaPublicKey(value, 'NEAR wallet public key')
}

export function readPlainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error(`${label} must be a plain object`)
  return value
}

export function assertExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  label: string,
  optional: readonly string[] = []
): void {
  const allowed = new Set([...required, ...optional])
  if (
    !required.every(key => Object.prototype.hasOwnProperty.call(value, key)) ||
    !Object.keys(value).every(key => allowed.has(key))
  ) {
    throw new Error(`${label} has invalid fields`)
  }
}

function publicKeyHashField(record: Record<string, unknown>): unknown {
  return Object.prototype.hasOwnProperty.call(record, 'publicKeyHash')
    ? record.publicKeyHash
    : undefined
}

function parseKeyMaterial(
  scheme: NearAccessKeyScheme,
  publicKey: unknown,
  publicKeyHash: unknown
):
  | { readonly scheme: 'ed25519'; readonly publicKey: string }
  | { readonly scheme: 'ml-dsa-65'; readonly publicKey: string; readonly publicKeyHash: string } {
  if (scheme === 'ed25519') {
    if (publicKeyHash !== undefined) {
      throw new Error('ed25519 NEAR access key publicKeyHash must be omitted')
    }
    return Object.freeze({
      scheme,
      publicKey: parseEd25519PublicKey(publicKey, 'NEAR access key public key')
    })
  }
  if (publicKeyHash === undefined || publicKeyHash === null) {
    throw new Error('ml-dsa-65 NEAR access key publicKeyHash is required')
  }
  return Object.freeze({
    scheme,
    publicKey: parseMlDsaPublicKey(publicKey, 'NEAR access key public key'),
    publicKeyHash: parseMlDsaPublicKeyHash(publicKeyHash, 'NEAR access key public key hash')
  })
}

function parseAddedAt(record: Record<string, unknown>): number | undefined {
  if (!Object.prototype.hasOwnProperty.call(record, 'addedAt')) return undefined
  const value = record.addedAt
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error('NEAR access key addedAt is invalid')
  }
  return value
}

function parseEd25519PublicKey(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.startsWith(ED25519_PUBLIC_KEY_PREFIX)) {
    throw new Error(`${label} must start with ed25519:`)
  }
  return parseNearPublicKey(value, label)
}

function parseMlDsaPublicKey(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.startsWith(ML_DSA_65_PUBLIC_KEY_PREFIX)) {
    throw new Error(`${label} must start with ml-dsa-65:`)
  }
  assertBase58ByteLength(
    value.slice(ML_DSA_65_PUBLIC_KEY_PREFIX.length),
    ML_DSA_65_PUBLIC_KEY_BYTES,
    `${label} key bytes`
  )
  return value
}

function parseMlDsaPublicKeyHash(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.startsWith(ML_DSA_65_PUBLIC_KEY_HASH_PREFIX)) {
    throw new Error(`${label} must start with ml-dsa-65-hash:`)
  }
  assertBase58ByteLength(
    value.slice(ML_DSA_65_PUBLIC_KEY_HASH_PREFIX.length),
    ML_DSA_65_PUBLIC_KEY_HASH_BYTES,
    `${label} hash bytes`
  )
  return value
}

// parseNearPublicKey rejects strings longer than 128 characters.
function assertBase58ByteLength(value: string, expectedBytes: number, label: string): void {
  const maximumCharacters = expectedBytes * 2
  if (value.length === 0 || value.length > maximumCharacters) {
    throw new Error(`${label} must encode ${expectedBytes} bytes`)
  }
  const littleEndianBytes = [0]
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character)
    if (digit < 0) throw new Error(`${label} must be base58`)
    let carry = digit
    for (let index = 0; index < littleEndianBytes.length; index += 1) {
      carry += littleEndianBytes[index] * 58
      littleEndianBytes[index] = carry & 0xff
      carry >>= 8
    }
    while (carry > 0) {
      littleEndianBytes.push(carry & 0xff)
      carry >>= 8
    }
  }
  let leadingZeroBytes = 0
  while (value[leadingZeroBytes] === '1') leadingZeroBytes += 1
  const significantBytes =
    littleEndianBytes.length === 1 && littleEndianBytes[0] === 0 ? 0 : littleEndianBytes.length
  if (leadingZeroBytes + significantBytes !== expectedBytes) {
    throw new Error(`${label} must encode ${expectedBytes} bytes`)
  }
}

function parseSigner(value: unknown, scheme: NearAccessKeyScheme): NearAccessKeySigner {
  const record = readPlainRecord(value, 'NEAR access key signer')
  if (record.kind === 'account') {
    assertExactKeys(record, ['kind'], 'NEAR access key signer')
    return Object.freeze({ kind: 'account' })
  }
  if (record.kind === 'wallet-seed') {
    assertExactKeys(record, ['kind', 'accountIndex'], 'NEAR access key signer')
    if (scheme !== 'ml-dsa-65') {
      throw new Error('Wallet-seed NEAR access keys must use ML-DSA-65')
    }
    return Object.freeze({
      kind: 'wallet-seed',
      accountIndex: parseWalletSeedAccountIndex(record.accountIndex)
    })
  }
  if (record.kind === 'mnemonic-vault') {
    assertExactKeys(record, ['kind', 'recordId', 'wordCount'], 'NEAR access key signer')
    const wordCount = parseWordCount(record.wordCount)
    if (wordCount !== (scheme === 'ml-dsa-65' ? 24 : 12)) {
      throw new Error('NEAR access key mnemonic length does not match its scheme')
    }
    return Object.freeze({
      kind: 'mnemonic-vault',
      recordId: parseBoundedString(record.recordId, 'NEAR access key vault id', 128),
      wordCount
    })
  }
  if (record.kind === 'hardware') {
    assertExactKeys(record, ['kind', 'vendor', 'derivationPath'], 'NEAR access key signer')
    if (scheme !== 'ed25519') throw new Error('Hardware NEAR access keys must use ed25519')
    return Object.freeze({
      kind: 'hardware',
      vendor: parseVendor(record.vendor),
      derivationPath: parseBoundedString(
        record.derivationPath,
        'NEAR access key derivation path',
        128
      )
    })
  }
  throw new Error('NEAR access key signer is invalid')
}

function parseWalletSeedAccountIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= 2 ** 31) {
    throw new Error('NEAR access key account index is invalid')
  }
  return value
}

function parseWordCount(value: unknown): 12 | 24 {
  if (value !== 12 && value !== 24) throw new Error('NEAR access key mnemonic length is invalid')
  return value
}

function parseVendor(value: unknown): 'ledger' | 'keystone' {
  if (value !== 'ledger' && value !== 'keystone') {
    throw new Error('NEAR access key hardware vendor is invalid')
  }
  return value
}

function parseBoundedString(value: unknown, label: string, maximum: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value
  ) {
    throw new Error(`${label} must be a bounded non-empty string`)
  }
  return value
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
