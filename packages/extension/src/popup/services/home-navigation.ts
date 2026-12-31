import type { AssetDomain } from './asset-domains'

export type HomeDefaultTab = 'assets' | 'explore' | 'providers' | 'activity'
export type HomeAssetDomain = Exclude<AssetDomain, 'all'>

function isHomeSecondaryTab(
  tab: string | null,
  domain: HomeAssetDomain
): tab is 'explore' | 'providers' | 'activity' {
  return tab === 'activity' || tab === (domain === 'shield' ? 'providers' : 'explore')
}

export function legacyShieldHomePath(search: string): string | null {
  const params = new URLSearchParams(search)
  if (params.get('tab') !== 'shield') return null
  return resolveLegacyShieldFundsPath(search)
}

export function resolveLegacyShieldFundsPath(search: string): string {
  const params = new URLSearchParams(search)
  const action = params.get('action')
  const assetId = params.get('assetId')
  const asset = assetId ? `&assetId=${encodeURIComponent(assetId)}` : ''
  if (action === 'send') return `/send?sourceMode=shield${asset}`
  if (action === 'receive') return `/receive?mode=shield${asset}`
  if (action === 'swap') return '/swap?balanceDomain=shield'
  return '/?domain=shield&tab=providers'
}

export function resolveHomeDefaultTab(search: string): HomeDefaultTab {
  const tab = new URLSearchParams(search).get('tab')
  return isHomeSecondaryTab(tab, resolveHomeAssetDomain(search)) ? tab : 'assets'
}

export function clearHomeTransactionFocus(search: string): string | null {
  const params = new URLSearchParams(search)
  if (!params.has('transactionId')) return null
  params.delete('transactionId')
  const remaining = params.toString()
  return remaining ? `/?${remaining}` : '/'
}

export function homeTabPath(search: string, tab: HomeDefaultTab): string {
  const params = new URLSearchParams(search)
  const domain = resolveHomeAssetDomain(search)
  params.set('domain', domain)
  params.delete('transactionId')
  if (isHomeSecondaryTab(tab, domain)) {
    params.set('tab', tab)
  } else {
    params.delete('tab')
  }
  if (tab !== 'activity') {
    params.delete('assetId')
    params.delete('mode')
  }
  const remaining = params.toString()
  return remaining ? `/?${remaining}` : '/'
}

export function clearHomeActivityAssetFilter(search: string): string {
  const params = new URLSearchParams(search)
  params.delete('assetId')
  params.delete('mode')
  const remaining = params.toString()
  return remaining ? `/?${remaining}` : '/'
}

export function resolveHomeAssetDomain(search: string): HomeAssetDomain {
  const params = new URLSearchParams(search)
  const domain = params.get('domain')
  if (domain === 'public' || domain === 'private' || domain === 'shield') return domain
  const tab = params.get('tab')
  return tab === 'activity' || tab === 'explore' ? 'public' : 'shield'
}

export function homeAssetDomainPath(search: string, domain: HomeAssetDomain): string {
  const params = new URLSearchParams(search)
  params.delete('transactionId')
  params.delete('assetId')
  params.delete('mode')
  params.set('domain', domain)
  if (resolveHomeDefaultTab(params.toString()) === 'assets') params.delete('tab')
  const remaining = params.toString()
  return remaining ? `/?${remaining}` : '/'
}
