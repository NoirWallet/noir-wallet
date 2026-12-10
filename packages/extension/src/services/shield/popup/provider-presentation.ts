import type { ChainDefinition } from '@/core/chains/registry'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import {
  SHIELD_PROVIDER_PRESENTATION,
  formatShieldProviderFiat as formatSharedShieldFiat
} from '@/services/shield/presentation'
import type { ShieldProvider } from '@/popup/services/asset-domains'

type SupportToken =
  | { readonly token: NearIntentsToken }
  | { readonly symbol: string; readonly nativeChain: string }

interface ShieldSupport {
  readonly networks: readonly string[]
  readonly tokens: readonly SupportToken[]
  readonly networkLabel: string
  readonly tokenLabel: string
}

export const SHIELD_PROVIDERS: Readonly<
  Record<
    ShieldProvider,
    { name: string; detailName: string; description: string; logo: string; tint: string }
  >
> = Object.freeze(
  Object.fromEntries(
    (Object.keys(SHIELD_PROVIDER_PRESENTATION) as readonly ShieldProvider[]).map(id => {
      const presentation = SHIELD_PROVIDER_PRESENTATION[id]
      return [
        id,
        {
          name: presentation.name,
          detailName: presentation.detailName,
          description: presentation.description({ network: 'mainnet' }),
          logo: presentation.logo,
          tint: presentation.tint
        }
      ]
    })
  ) as Record<
    ShieldProvider,
    { name: string; detailName: string; description: string; logo: string; tint: string }
  >
)

export const shieldSupportAdapters: Record<
  ShieldProvider,
  (
    networks: readonly ChainDefinition[],
    tokens: readonly NearIntentsToken[] | null
  ) => ShieldSupport
> = {
  'near-confidential': (networks, tokens) =>
    SHIELD_PROVIDER_PRESENTATION['near-confidential'].support({
      networks,
      tokens
    }) as ShieldSupport,
  'zcash-shield': (networks, tokens) =>
    SHIELD_PROVIDER_PRESENTATION['zcash-shield'].support({ networks, tokens }) as ShieldSupport
}

export function formatShieldProviderFiat(fiat: string | null | undefined, hidden: boolean): string {
  return formatSharedShieldFiat(fiat, hidden)
}
