import {
  legacyShieldHomePath,
  resolveHomeAssetDomain,
  resolveHomeDefaultTab,
  type HomeDefaultTab
} from './utils/home-navigation'
import type { HomeAssetDomain } from '@/core/portfolio/domain-balance-policy'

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
