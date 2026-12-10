import type { ChainDefinition } from '@/core/chains/registry'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import type { Network } from '@/types'

export interface ShieldSupportToken {
  readonly token?: NearIntentsToken
  readonly symbol?: string
  readonly nativeChain?: string
}

export interface ShieldChainIcon {
  readonly key: string
  readonly label: string
  readonly iconChain: string
}

export interface ShieldSupportView {
  readonly networks: readonly string[]
  readonly tokens: readonly ShieldSupportToken[]
  readonly networkLabel: string
  readonly tokenLabel: string
  readonly chainIcons: readonly ShieldChainIcon[]
}

export interface ShieldProviderPresentation {
  readonly name: string
  readonly detailName: string
  readonly logo: string
  readonly tint: string
  readonly balanceLabel: string
  readonly emptyLabel: string
  description(input: Readonly<{ network: Network; zcashHeight?: number }>): string
  support(
    input: Readonly<{
      networks: readonly ChainDefinition[]
      tokens: readonly NearIntentsToken[] | null
    }>
  ): ShieldSupportView
}
