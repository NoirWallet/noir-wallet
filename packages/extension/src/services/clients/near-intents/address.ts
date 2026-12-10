import { isAddress } from 'viem'
import { parseNearAccountId } from '@/core/chains/near/identifiers'

export function canonicalNearAccountId(value: string): string | null {
  try {
    const accountId = parseNearAccountId(value)
    return accountId === value ? accountId : null
  } catch {
    return null
  }
}

export function isCanonicalNearAccountId(value: string): boolean {
  return canonicalNearAccountId(value) !== null
}

/** Any 20-byte hex account, including the zero address and non-checksummed mixed case. */
export function isConfidentialEvmSigner(signerId: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(signerId)
}

export function isNonZeroEvmHex(value: string): boolean {
  return isConfidentialEvmSigner(value) && !/^0x0{40}$/i.test(value)
}

export function canonicalConfidentialSigner(signerId: string): string {
  return isConfidentialEvmSigner(signerId) ? signerId.toLowerCase() : signerId
}

export function lowercaseEvmAddress(value: string): string {
  return isAddress(value) ? value.toLowerCase() : value
}

export function isNonZeroEvmAddress(value: string): boolean {
  return isAddress(value) && !/^0x0{40}$/i.test(value)
}

export function sameQuotedAddress(left: unknown, right: unknown): boolean {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return isConfidentialEvmSigner(right)
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}
