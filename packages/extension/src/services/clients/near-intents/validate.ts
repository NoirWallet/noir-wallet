import { NOIR_MOVE_REFERRAL, NOIR_PRIVATELY_REFERRAL } from './constants'
import type { NoirPublicConfidentialTransferReferral } from './types'

export function isNoirPublicConfidentialTransferReferral(
  referral: unknown
): referral is NoirPublicConfidentialTransferReferral {
  return referral === NOIR_PRIVATELY_REFERRAL || referral === NOIR_MOVE_REFERRAL
}

export function isSwapTokenRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function isCoinGeckoImageUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.hostname === 'coin-images.coingecko.com' &&
      url.username === '' &&
      url.password === '' &&
      url.pathname.startsWith('/coins/images/')
    )
  } catch {
    return false
  }
}
