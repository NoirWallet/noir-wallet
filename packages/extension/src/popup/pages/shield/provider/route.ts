import type { ShieldProvider } from '@/services/portfolio/asset-domains'

export type ShieldProviderMode = 'private' | 'public'

export function readShieldProviderRoute(params: URLSearchParams): {
  readonly provider: ShieldProvider | null
  readonly assetId: string | null
  readonly mode: ShieldProviderMode
} {
  const requestedProvider = params.get('provider')
  return {
    provider:
      requestedProvider === 'near-confidential' || requestedProvider === 'zcash-shield'
        ? requestedProvider
        : null,
    assetId: params.get('assetId'),
    mode: params.get('mode') === 'private' ? 'private' : 'public'
  }
}
