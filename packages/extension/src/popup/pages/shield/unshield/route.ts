import type { ShieldProvider } from '@/services/portfolio/asset-domains'

export function readUnshieldRoute(params: URLSearchParams): {
  readonly assetId: string | null
  readonly provider: ShieldProvider | null
} {
  const provider = params.get('provider')
  return {
    assetId: params.get('assetId'),
    provider: provider === 'zcash-shield' || provider === 'near-confidential' ? provider : null
  }
}
