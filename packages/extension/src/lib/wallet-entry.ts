import type { ActivityBalanceDomain } from '@/core/activity/activity-balance-domains'

export type ActivityRoute = `/?tab=activity${string}`
export type WalletEntryRoute =
  | '/manage-tokens'
  | ReturnType<typeof accountNetworksPath>
  | ActivityRoute

export function accountNetworksPath(walletId: string, accountId: string) {
  return `/account-networks?walletId=${encodeURIComponent(walletId)}&accountId=${encodeURIComponent(accountId)}` as const
}

export function homeActivityPath(
  domain: ActivityBalanceDomain = 'public',
  transactionId?: string
): ActivityRoute {
  const params = new URLSearchParams()
  if (domain !== 'public') params.set('domain', domain)
  if (transactionId) params.set('transactionId', transactionId)
  return `/?tab=activity${params.size ? `&${params}` : ''}`
}

export function resolveWalletEntryRoute(hash: string): WalletEntryRoute | '/' {
  if (hash === '#/manage-tokens') return '/manage-tokens'
  if (hash.startsWith('#/account-networks?')) {
    const params = new URLSearchParams(hash.slice(hash.indexOf('?') + 1))
    const walletId = params.get('walletId')
    const accountId = params.get('accountId')
    if (!walletId || !accountId) return '/'
    const route = accountNetworksPath(walletId, accountId)
    return hash === `#${route}` ? route : '/'
  }
  if (!hash.startsWith('#/?')) return '/'
  const params = new URLSearchParams(hash.slice(3))
  if (params.get('tab') !== 'activity') return '/'
  const domain = params.get('domain')
  return homeActivityPath(
    domain === 'shield' || domain === 'private' ? domain : 'public',
    params.get('transactionId') ?? undefined
  )
}
