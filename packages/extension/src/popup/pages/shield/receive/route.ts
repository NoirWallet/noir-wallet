import type { ShieldProvider } from '@/services/portfolio/asset-domains'

export interface ShieldReceiveEntry {
  readonly assetId: string | null
  readonly provider: ShieldProvider | null
}

export function readShieldReceiveRoute(params: URLSearchParams): {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly entry: ShieldReceiveEntry
} {
  const provider = params.get('provider')
  return {
    walletId: params.get('walletId'),
    accountId: params.get('accountId'),
    entry: {
      assetId: params.get('assetId'),
      provider: provider === 'zcash-shield' || provider === 'near-confidential' ? provider : null
    }
  }
}
