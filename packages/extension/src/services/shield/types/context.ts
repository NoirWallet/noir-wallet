import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import type { KeySource, Network } from '@/types'

export interface ShieldScope {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
}

export interface ShieldAssetRef {
  readonly chainId: string
  readonly assetId: string
}

export interface ShieldContext {
  readonly network: Network
  readonly account: AccountNetworksView | null
  readonly keySource?: KeySource
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly nearMessageKey?: NearMessageKeyFacts | null
  readonly portfolio?: PortfolioReadModel | null
  readonly catalog?: readonly NearIntentsToken[]
}

/** Facts computed once per quick-shield pass. Providers only interpret them. */
export interface QuickShieldFacts {
  readonly nativeZec: boolean
  readonly canShieldNativeZcash: boolean
  readonly nearEligibleAsset: boolean
  readonly hasTransparentAddress: boolean
  readonly nearZcashEnabled: boolean
  readonly nearChain: boolean
}
