import type { HomeAssetDomain } from '@/core/portfolio/domain-balance-policy'
import type { SwapApprovalContinuation } from '@/core/swap/swap-approval-types'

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

export function resolveSwapBalanceDomain(
  params: URLSearchParams,
  approval?: Pick<SwapApprovalContinuation, 'transactionId' | 'sourceMode'>
): SwapBalanceDomain {
  if (approval && params.get('resumeApproval') === approval.transactionId) {
    return approval.sourceMode === 'private' ? 'private' : 'public'
  }
  const value = params.get('balanceDomain')
  if (value === 'private' || value === 'shield' || value === 'public') return value
  return 'public'
}

export function swapSearchWithDomain(
  params: URLSearchParams,
  domain: SwapBalanceDomain,
  reason: 'canonical' | 'manual' | 'legacy-shield' = 'canonical'
): URLSearchParams {
  const next = new URLSearchParams(params)
  if (reason === 'manual') next.delete('resumeApproval')
  if (reason === 'legacy-shield' && params.get('balanceDomain') !== 'shield') {
    next.delete('fundingSource')
  }
  next.set('balanceDomain', domain)
  if (domain !== 'shield') {
    next.delete('shieldZecSource')
    next.delete('provider')
    next.delete('nativeZecDestination')
  }
  return next
}
