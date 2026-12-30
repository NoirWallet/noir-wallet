import {
  getZcashAddressMemoSupport,
  hasTransparentIncludingUnifiedEncoding
} from '../core/zcash/address'
import type { AddressType } from '../types/wallet'

/** Largest memo a shielded output can carry (ZIP 302). */
export const MAX_ZCASH_MEMO_BYTES = 512

/** Memo size as sent on-chain. UTF-8 characters can take more than one byte. */
export function getZcashMemoByteLength(memo: string): number {
  return new TextEncoder().encode(memo).length
}

/** Returns whether the recipient is a mainnet or testnet transparent address. */
export function isTransparentZcashAddress(recipient: string): boolean {
  return getZcashAddressMemoSupport(recipient) === false
}

/** Classifies recognized mainnet and testnet Zcash address prefixes for display. */
export function detectZcashAddressType(address: string): AddressType {
  if (hasTransparentIncludingUnifiedEncoding(address)) return 'bonsai'
  return supportsZcashMemo(address) ? 'shielded' : 'transparent'
}

/** Memo-capable formats supported by this wallet; submission still validates the full address. */
export function supportsZcashMemo(recipient: string): boolean {
  return getZcashAddressMemoSupport(recipient) === true
}

/**
 * Returns a memo only when the recipient can carry one under ZIP-321.
 * Transparent Zcash outputs cannot contain memos.
 */
export function sanitizeMemoForRecipient(recipient: string, memo?: string): string | undefined {
  if (!memo) return undefined
  return isTransparentZcashAddress(recipient) ? undefined : memo
}
