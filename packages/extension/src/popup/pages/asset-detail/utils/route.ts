import { parseAssetId } from '@/core/chains/registry'
import type { AssetDomain } from '@/services/portfolio/asset-domains'
import type { readAssetDetailRoute } from '../route'

export function parseRequestedAsset(assetId: string | null) {
  if (!assetId) return null
  try {
    return parseAssetId(assetId)
  } catch {
    return null
  }
}

export function resolveInitialDomain(route: ReturnType<typeof readAssetDetailRoute>): AssetDomain {
  if (
    route.domain === 'public' ||
    route.domain === 'private' ||
    route.domain === 'shield' ||
    route.domain === 'all'
  ) {
    return route.domain
  }
  if (route.history === 'shield') return 'shield'
  if (route.mode === 'private') return 'private'
  return 'all'
}

export function isAssetDetailInfoView(view: string | null): boolean {
  return view === 'info'
}
