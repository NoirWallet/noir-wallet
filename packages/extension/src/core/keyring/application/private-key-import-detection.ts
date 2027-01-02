import type { PrivateKeyFamily } from '@/config/multichain-feature-flags'
import { decodeNearBase58 } from '@/core/chains/near/identifiers'

export type PrivateKeyImportChainFamily = PrivateKeyFamily

export const PRIVATE_KEY_IMPORT_MAX_CHARACTERS = 6_000

export interface PrivateKeyImportDetection {
  readonly chainFamily: PrivateKeyImportChainFamily
  readonly format:
    | 'evm-prefixed-hex'
    | 'ambiguous-hex'
    | 'bitcoin-wif'
    | 'solana-base58'
    | 'solana-json'
    | 'near-ed25519'
    | 'near-ml-dsa-65'
  readonly ambiguous: boolean
  readonly compatibleFamilies: readonly PrivateKeyImportChainFamily[]
}

const HEX_PRIVATE_KEY = /^[0-9a-fA-F]{64}$/
const PREFIXED_HEX_PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/
const COMPRESSED_BITCOIN_WIF = /^(?:[KLc][1-9A-HJ-NP-Za-km-z]{51})$/
const BARE_BASE58_PRIVATE_KEY = /^[1-9A-HJ-NP-Za-km-z]+$/
const SOLANA_BASE58_PRIVATE_KEY = /^[1-9A-HJ-NP-Za-km-z]{43,44}$|^[1-9A-HJ-NP-Za-km-z]{87,88}$/
const NEAR_PRIVATE_KEY =
  /^ed25519:[1-9A-HJ-NP-Za-km-z]{43,44}$|^ed25519:[1-9A-HJ-NP-Za-km-z]{87,88}$/
const ML_DSA_PREFIX = 'ml-dsa-65:'
const ML_DSA_SEED_BYTES = 32
const ML_DSA_EXPANDED_BYTES = 4_032
const ML_DSA_EXPANDED_BASE58_CHARACTERS = Math.floor((ML_DSA_EXPANDED_BYTES * 138) / 100) + 1

function detection(
  chainFamily: PrivateKeyImportChainFamily,
  format: PrivateKeyImportDetection['format'],
  ambiguous: boolean,
  compatibleFamilies: readonly PrivateKeyImportChainFamily[]
): PrivateKeyImportDetection {
  return Object.freeze({
    chainFamily,
    format,
    ambiguous,
    compatibleFamilies: Object.freeze(compatibleFamilies)
  })
}

function isSolanaJsonPrivateKey(value: string): boolean {
  if (!value.startsWith('[') || !value.endsWith(']') || value.length > 512) return false
  try {
    const bytes: unknown = JSON.parse(value)
    return (
      Array.isArray(bytes) &&
      (bytes.length === 32 || bytes.length === 64) &&
      bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    )
  } catch {
    return false
  }
}

function isBase58ByteLength(value: string, bytes: number, maximumCharacters: number): boolean {
  try {
    decodeNearBase58(value, bytes, 'NEAR ML-DSA-65 private key', maximumCharacters)
    return true
  } catch {
    return false
  }
}

export function detectPrivateKeyImport(value: string): PrivateKeyImportDetection | null {
  const candidate = value.trim()
  if (candidate.startsWith(ML_DSA_PREFIX)) {
    if (candidate.length > PRIVATE_KEY_IMPORT_MAX_CHARACTERS) return null
    const body = candidate.slice(ML_DSA_PREFIX.length)
    const accepted =
      isBase58ByteLength(body, ML_DSA_SEED_BYTES, 128) ||
      isBase58ByteLength(body, ML_DSA_EXPANDED_BYTES, ML_DSA_EXPANDED_BASE58_CHARACTERS)
    return accepted ? detection('near', 'near-ml-dsa-65', false, ['near']) : null
  }
  if (COMPRESSED_BITCOIN_WIF.test(candidate)) {
    return detection('bip122', 'bitcoin-wif', false, ['bip122'])
  }
  if (NEAR_PRIVATE_KEY.test(candidate)) {
    return detection('near', 'near-ed25519', false, ['near'])
  }
  if (isSolanaJsonPrivateKey(candidate)) {
    return detection('solana', 'solana-json', false, ['solana'])
  }
  if (SOLANA_BASE58_PRIVATE_KEY.test(candidate)) {
    return detection('solana', 'solana-base58', true, ['solana', 'near'])
  }
  if (PREFIXED_HEX_PRIVATE_KEY.test(candidate)) {
    return detection('eip155', 'evm-prefixed-hex', false, ['eip155'])
  }
  if (HEX_PRIVATE_KEY.test(candidate)) {
    return detection('eip155', 'ambiguous-hex', true, ['eip155'])
  }
  return null
}

export function selectPrivateKeyImportDetection(
  detected: PrivateKeyImportDetection | null,
  enabledFamilies: readonly PrivateKeyImportChainFamily[]
): PrivateKeyImportDetection | null {
  if (!detected) return null
  const enabled = new Set(enabledFamilies)
  if (detected.format !== 'solana-base58') {
    return enabled.has(detected.chainFamily) ? detected : null
  }
  const compatible = detected.compatibleFamilies.filter(family => enabled.has(family))
  if (compatible.length === 0) return null
  if (compatible.length === 1) {
    return detection(compatible[0], detected.format, false, compatible)
  }
  const chainFamily = compatible.includes(detected.chainFamily)
    ? detected.chainFamily
    : compatible[0]
  return detection(chainFamily, detected.format, true, compatible)
}

export function normalizeImportedNearPrivateKey(
  privateKey: string,
  chainFamily: PrivateKeyImportChainFamily
): string {
  if (
    chainFamily !== 'near' ||
    privateKey.includes(':') ||
    !BARE_BASE58_PRIVATE_KEY.test(privateKey)
  ) {
    return privateKey
  }
  if (
    privateKey.length >= ML_DSA_EXPANDED_BYTES &&
    isBase58ByteLength(privateKey, ML_DSA_EXPANDED_BYTES, ML_DSA_EXPANDED_BASE58_CHARACTERS)
  ) {
    return privateKey
  }
  return `ed25519:${privateKey}`
}
