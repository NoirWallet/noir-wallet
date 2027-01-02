import { readShieldEntry, type ShieldProvider } from '@/services/shield/provider-registry'

export type ShieldProviderMode = 'private' | 'public'

export function readShieldProviderRoute(params: URLSearchParams): {
  readonly provider: ShieldProvider | null
  readonly assetId: string | null
  readonly mode: ShieldProviderMode
} {
  return {
    ...readShieldEntry(params),
    mode: params.get('mode') === 'private' ? 'private' : 'public'
  }
}
