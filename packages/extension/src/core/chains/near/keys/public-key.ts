import { sha3_256 } from '@noble/hashes/sha3'

import {
  decodeNearBase58,
  encodeNearBase58,
  nearImplicitAccountIdFromPublicKey,
  parseNearPublicKey
} from '../identifiers'

export const NEAR_ED25519_PUBLIC_KEY_BYTES = 32
export const NEAR_ED25519_SIGNATURE_BYTES = 64
export const NEAR_ML_DSA_65_PUBLIC_KEY_BYTES = 1952
export const NEAR_ML_DSA_65_SIGNATURE_BYTES = 3309
export const NEAR_ML_DSA_65_PUBLIC_KEY_HASH_DOMAIN = 'near:ml-dsa-65-pubkey-hash:v1'

const ED25519_PREFIX = 'ed25519:'
const SECP256K1_PREFIX = 'secp256k1:'
const ML_DSA_65_PREFIX = 'ml-dsa-65:'
const ML_DSA_65_HASH_PREFIX = 'ml-dsa-65-hash:'
const SECP256K1_PUBLIC_KEY_BYTES = 64
const LIST_PUBLIC_KEY_ERROR =
  'NEAR access key list public key must be ed25519, secp256k1, ml-dsa-65, or ml-dsa-65-hash'
const IMPLICIT_ACCOUNT_ID = /^[0-9a-f]{64}$/
const PUBLIC_KEY_HASH_BYTES = 32
const HASH_DOMAIN_BYTES = new TextEncoder().encode(NEAR_ML_DSA_65_PUBLIC_KEY_HASH_DOMAIN)
// chain-near uses len * 138 / 100 + 1 as the base58 character ceiling.
const ML_DSA_65_PUBLIC_KEY_BASE58_CHARACTERS =
  Math.floor((NEAR_ML_DSA_65_PUBLIC_KEY_BYTES * 138) / 100) + 1

export type NearPublicKey =
  | {
      readonly scheme: 'ed25519'
      readonly publicKey: string
      readonly bytes: Uint8Array
    }
  | {
      readonly scheme: 'ml-dsa-65'
      readonly publicKey: string
      readonly bytes: Uint8Array
      readonly publicKeyHash: string
    }

export function parseNearAnyPublicKey(input: string): NearPublicKey {
  if (typeof input !== 'string') {
    throw new Error('NEAR public key must be an ed25519 or ml-dsa-65 key')
  }
  if (input.startsWith(ED25519_PREFIX)) return parseEd25519PublicKey(input)
  if (input.startsWith(ML_DSA_65_PREFIX)) return parseMlDsa65PublicKey(input)
  throw new Error('NEAR public key must be an ed25519 or ml-dsa-65 key')
}

// Keep the local key match only when signerId is the derived implicit of this
// public key. Another 64-hex signer is a delegated account; Full Access authorizes it.
export function assertNearImplicitAccountSigner(
  signerId: string,
  publicKey: string,
  message: string
): void {
  if (!IMPLICIT_ACCOUNT_ID.test(signerId)) return
  const parsed = parseNearAnyPublicKey(publicKey)
  if (parsed.scheme === 'ml-dsa-65') return
  if (signerId === nearImplicitAccountIdFromPublicKey(parsed.publicKey)) return
  void message
}

export function mlDsa65PublicKeyHash(publicKeyBytes: Uint8Array): string {
  if (publicKeyBytes.byteLength !== NEAR_ML_DSA_65_PUBLIC_KEY_BYTES) {
    throw new Error('NEAR ML-DSA-65 public key must be 1952 bytes')
  }
  const prefixed = new Uint8Array(HASH_DOMAIN_BYTES.byteLength + publicKeyBytes.byteLength)
  prefixed.set(HASH_DOMAIN_BYTES)
  prefixed.set(publicKeyBytes, HASH_DOMAIN_BYTES.byteLength)
  return `${ML_DSA_65_HASH_PREFIX}${encodeNearBase58(sha3_256(prefixed))}`
}

export function parseNearAccessKeyListPublicKey(input: string): string {
  if (typeof input !== 'string') throw new Error(LIST_PUBLIC_KEY_ERROR)
  if (input.startsWith(ED25519_PREFIX)) return parseNearPublicKey(input)
  if (input.startsWith(SECP256K1_PREFIX)) {
    decodeNearBase58(
      input.slice(SECP256K1_PREFIX.length),
      SECP256K1_PUBLIC_KEY_BYTES,
      'NEAR secp256k1 public key'
    )
    return input
  }
  // Hash form stays a hash. A full ml-dsa-65 key is kept whole so confirmation can match it.
  if (input.startsWith(ML_DSA_65_PREFIX)) {
    try {
      const parsed = parseNearAnyPublicKey(input)
      if (parsed.scheme !== 'ml-dsa-65') throw new Error(LIST_PUBLIC_KEY_ERROR)
      return parsed.publicKey
    } catch (error) {
      if (error instanceof Error && error.message === LIST_PUBLIC_KEY_ERROR) throw error
      throw new Error(LIST_PUBLIC_KEY_ERROR)
    }
  }
  if (input.startsWith(ML_DSA_65_HASH_PREFIX)) {
    decodeNearBase58(
      input.slice(ML_DSA_65_HASH_PREFIX.length),
      PUBLIC_KEY_HASH_BYTES,
      'NEAR ML-DSA-65 public key hash'
    )
    return input
  }
  throw new Error(LIST_PUBLIC_KEY_ERROR)
}

function parseEd25519PublicKey(input: string): NearPublicKey {
  const publicKey = parseNearPublicKey(input)
  const bytes = decodeNearBase58(
    publicKey.slice(ED25519_PREFIX.length),
    NEAR_ED25519_PUBLIC_KEY_BYTES,
    'NEAR public key key bytes'
  )
  return Object.freeze({ scheme: 'ed25519', publicKey, bytes })
}

function parseMlDsa65PublicKey(input: string): NearPublicKey {
  const bytes = decodeNearBase58(
    input.slice(ML_DSA_65_PREFIX.length),
    NEAR_ML_DSA_65_PUBLIC_KEY_BYTES,
    'NEAR ML-DSA-65 public key',
    ML_DSA_65_PUBLIC_KEY_BASE58_CHARACTERS
  )
  return Object.freeze({
    scheme: 'ml-dsa-65',
    publicKey: input,
    bytes,
    publicKeyHash: mlDsa65PublicKeyHash(bytes)
  })
}
