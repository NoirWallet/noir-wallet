export const MAX_CONFIDENTIAL_PROVIDER_FEE_BPS = 25
export const INTENTS_CONTRACT = 'intents.near'
export const VERSIONED_NONCE_PREFIX = new Uint8Array([86, 40, 246, 198])
export const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** Shown when a quoted app fee cannot be charged on a cluster leg. */
export const CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR =
  'Amount is too small to cover the quoted fee.'
