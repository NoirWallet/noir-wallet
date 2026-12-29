import { decodeBase58, encodeBase58, parseBase58 } from '@/lib/base58'

const NEAR_ACCOUNT_ID_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/

export function encodeNearBase58(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) throw new Error('NEAR public key bytes must not be empty')
  return encodeBase58(bytes)
}

export function decodeNearBase58(
  value: unknown,
  expectedBytes: number,
  label: string,
  maximumCharacters = 128
): Uint8Array {
  return decodeBase58(value, expectedBytes, label, maximumCharacters)
}

export function parseNearBase58(value: unknown, expectedBytes: number, label: string): string {
  return parseBase58(value, expectedBytes, label)
}

export function canonicalNearAccountId(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length < 2 ||
    value.length > 64 ||
    !NEAR_ACCOUNT_ID_PATTERN.test(value)
  ) {
    return null
  }
  return value
}

export function parseNearAccountId(value: unknown, label = 'NEAR account ID'): string {
  const accountId = canonicalNearAccountId(value)
  if (accountId === null) throw new Error(`${label} must be a canonical NEAR account ID`)
  return accountId
}

// A lowercase 0x EVM address matches the NEAR account pattern, but ORIGIN_CHAIN
// refunds on NEAR must be a NEAR account.
export function parseNearOriginRefundAccount(value: unknown): string {
  const accountId = parseNearAccountId(value, 'NEAR refund account')
  if (/^0x[0-9a-f]{40}$/.test(accountId)) {
    throw new Error('NEAR refund account must not be an EVM address')
  }
  return accountId
}

export function isNearImplicitAccountId(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

export function parseNearPublicKey(value: unknown, label = 'NEAR public key'): string {
  if (typeof value !== 'string' || !value.startsWith('ed25519:')) {
    throw new Error(`${label} must be an ed25519 NEAR public key`)
  }
  parseNearBase58(value.slice('ed25519:'.length), 32, `${label} key bytes`)
  return value
}

export function nearImplicitAccountIdFromPublicKey(publicKeyValue: unknown): string {
  const publicKey = parseNearPublicKey(publicKeyValue)
  return [...decodeBase58(publicKey.slice('ed25519:'.length), 32, 'NEAR public key')]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

export function nearPublicKeyFromImplicitAccountId(accountIdValue: unknown): string {
  const accountId = parseNearAccountId(accountIdValue)
  if (!isNearImplicitAccountId(accountId)) {
    throw new Error('NEAR account ID must be a lowercase implicit account ID')
  }
  const bytes = new Uint8Array(32)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(accountId.slice(index * 2, index * 2 + 2), 16)
  }
  return parseNearPublicKey(`ed25519:${encodeBase58(bytes)}`)
}
