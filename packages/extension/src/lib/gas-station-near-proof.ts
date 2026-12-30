import {
  NEAR_ED25519_SIGNATURE_BYTES,
  NEAR_ML_DSA_65_SIGNATURE_BYTES,
  parseNearAnyPublicKey
} from '@/core/chains/near'
import { base64ToBytes } from '@/lib/bytes'

const NEAR_NONCE = /^[A-Za-z0-9+/]{43}=$/

export function parseGasStationNearPublicKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    return parseNearAnyPublicKey(value).publicKey
  } catch {
    return null
  }
}

export function isGasStationNearNonce(value: unknown): value is string {
  if (typeof value !== 'string' || !NEAR_NONCE.test(value)) return false
  try {
    return base64ToBytes(value).byteLength === 32
  } catch {
    return false
  }
}

export function isGasStationNearSignature(signature: unknown, publicKey: unknown): boolean {
  const parsedKey = parseGasStationNearPublicKey(publicKey)
  if (!parsedKey || typeof signature !== 'string' || signature.length === 0) return false
  try {
    const scheme = parseNearAnyPublicKey(parsedKey).scheme
    const expected =
      scheme === 'ml-dsa-65' ? NEAR_ML_DSA_65_SIGNATURE_BYTES : NEAR_ED25519_SIGNATURE_BYTES
    return base64ToBytes(signature).byteLength === expected
  } catch {
    return false
  }
}

export function isGasStationNearProof(
  publicKey: unknown,
  nonce: unknown,
  signature?: unknown
): boolean {
  if (!parseGasStationNearPublicKey(publicKey) || !isGasStationNearNonce(nonce)) return false
  return signature === undefined || isGasStationNearSignature(signature, publicKey)
}
