import type { HomeAssetDomain } from '@/core/portfolio/domain-balance-policy'

const LEGACY_SWAP_FLAGS = [
  'privateTransfer',
  'publicPrivacySend',
  'crossChainWithdraw',
  'privateDestination',
  'privateFundingRequestId',
  'balanceTransfer'
] as const

export type SwapBalanceDomain = HomeAssetDomain

export function isPublicPrivacySendRoute(params: URLSearchParams): boolean {
  return params.get('publicPrivacySend') === '1'
}

export function isIncognitoSwapRoute(params: URLSearchParams): boolean {
  if (isPublicPrivacySendRoute(params)) return false
  if (params.get('privateTransfer') === '1') return true
  if (params.has('crossChainWithdraw')) return true
  if (params.get('privateDestination') === '1') return true
  if (params.get('privateFundingRequestId')) return true
  if (params.get('balanceTransfer') === '1') return true
  return false
}

export function isOrdinarySwapRoute(params: URLSearchParams): boolean {
  if (isPublicPrivacySendRoute(params) || isIncognitoSwapRoute(params)) return false
  return LEGACY_SWAP_FLAGS.every(flag => !params.has(flag) || params.get(flag) === '0')
}

export function resolveSwapBalanceDomain(params: URLSearchParams): SwapBalanceDomain {
  const value = params.get('balanceDomain')
  if (value === 'private' || value === 'shield' || value === 'public') return value
  return 'public'
}

export function swapSearchWithDomain(
  params: URLSearchParams,
  domain: SwapBalanceDomain
): URLSearchParams {
  const next = new URLSearchParams(params)
  next.set('balanceDomain', domain)
  if (domain !== 'shield') {
    next.delete('shieldZecSource')
    next.delete('provider')
    next.delete('nativeZecDestination')
  }
  return next
}
