import { decodeNearBase58 } from '../identifiers'
import { parseNearAccessKeyListPublicKey, parseNearAnyPublicKey } from '../keys/public-key'

const HASH_PREFIX = 'ml-dsa-65-hash:'
const SECP256K1_PREFIX = 'secp256k1:'
const SECP256K1_PUBLIC_KEY_BYTES = 64

export type NearChainPublicKey =
  | { readonly form: 'ed25519'; readonly publicKey: string }
  | {
      readonly form: 'ml-dsa-65'
      readonly publicKey: string
      readonly publicKeyHash: string
    }
  | { readonly form: 'ml-dsa-65-hash'; readonly publicKey: string }
  | { readonly form: 'secp256k1'; readonly publicKey: string }

export function readNearChainPublicKey(value: string): NearChainPublicKey {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error('NEAR chain access key public key is invalid')
  }
  // ml-dsa-65-hash: 同样以 ml-dsa-65: 开头，必须先识别 hash，否则会被当成完整公钥。
  if (value.startsWith(HASH_PREFIX)) return readHash(value)
  if (value.startsWith('ed25519:') || value.startsWith('ml-dsa-65:')) return readFull(value)
  if (value.startsWith(SECP256K1_PREFIX)) return readSecp256k1(value)
  throw new Error('NEAR chain access key public key is invalid')
}

function readHash(value: string): NearChainPublicKey {
  let publicKey: string
  try {
    publicKey = parseNearAccessKeyListPublicKey(value)
  } catch {
    throw new Error('NEAR chain access key public key is invalid')
  }
  if (!publicKey.startsWith(HASH_PREFIX)) {
    throw new Error('NEAR chain access key public key is invalid')
  }
  return Object.freeze({ form: 'ml-dsa-65-hash', publicKey })
}

function readFull(value: string): NearChainPublicKey {
  try {
    const parsed = parseNearAnyPublicKey(value)
    if (parsed.scheme === 'ed25519') {
      return Object.freeze({ form: 'ed25519', publicKey: parsed.publicKey })
    }
    return Object.freeze({
      form: 'ml-dsa-65',
      publicKey: parsed.publicKey,
      publicKeyHash: parsed.publicKeyHash
    })
  } catch {
    throw new Error('NEAR chain access key public key is invalid')
  }
}

function readSecp256k1(value: string): NearChainPublicKey {
  try {
    decodeNearBase58(
      value.slice(SECP256K1_PREFIX.length),
      SECP256K1_PUBLIC_KEY_BYTES,
      'NEAR secp256k1 public key'
    )
  } catch {
    throw new Error('NEAR chain access key public key is invalid')
  }
  return Object.freeze({ form: 'secp256k1', publicKey: value })
}
