import {
  legacyShieldHomePath,
  resolveHomeAssetDomain,
  resolveHomeDefaultTab,
  type HomeAssetDomain,
  type HomeDefaultTab
} from '../../services/home-navigation'

export function readHomeRoute(search: string): {
  readonly transactionId: string | null
  readonly assetId: string | null
  readonly activeTab: HomeDefaultTab
  readonly requestedAssetDomain: HomeAssetDomain
  readonly legacyShieldPath: string | null
} {
  const params = new URLSearchParams(search)
  return {
    transactionId: params.get('transactionId'),
    assetId: params.get('assetId') || null,
    activeTab: resolveHomeDefaultTab(search),
    requestedAssetDomain: resolveHomeAssetDomain(search),
    legacyShieldPath: legacyShieldHomePath(search)
  }
}
