import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import type { ActivityItem } from '@/core/activity'
import type { ChainDefinition } from '@/core/chains/registry'
import type { PortfolioAssetView } from '@/core/portfolio'
import type { NearConfidentialSummary } from '@/core/portfolio/near-confidential-holdings'
import type { ShieldZcashVaultEntry } from './zcash-entry'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { isAccountScopeForNetwork, type AccountScope } from '@/core/wallet/account-scope'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { ShieldFundingAsset } from '@/services/shield/transfer'
import type { KeySource, Network } from '@/types/wallet'

export type ShieldOperation = 'send' | 'receive' | 'swap' | 'shield' | 'unshield'

export interface ShieldVaultContext extends ShieldProviderContext {
  readonly near: NearConfidentialSummary
  readonly directory: readonly ChainDefinition[]
  readonly zcash: ShieldZcashVaultEntry
  readonly loading: boolean
  readonly loadingShieldBalances: boolean
  readonly pricesLoading: boolean
  readonly groupFiat: string | null
}

export interface ShieldVault {
  readonly visible: boolean
  readonly available: boolean
  readonly needsActivation: boolean
  readonly networks: readonly ChainDefinition[]
  readonly fiat: string | null
  readonly loading: boolean
  readonly actions: readonly ('send' | 'receive' | 'swap')[]
}

export interface ShieldProviderDefinition {
  readonly id: string
  readonly operations: readonly ShieldOperation[]
  readonly pickerOrder: number
  readonly isEligible: (request: ShieldEligibility) => boolean
  readonly matchesChain: (chain: ChainDefinition) => boolean
  readonly readBalance: (
    asset: PortfolioAssetView
  ) => { readonly raw: string | null; readonly known: boolean } | null
  readonly matchesActivity: (
    item: ActivityItem,
    chainId: string,
    selected: boolean,
    confidential: boolean
  ) => boolean
  readonly vault: (context: ShieldVaultContext) => ShieldVault
  readonly receiveAddress?: (context: ShieldProviderContext) => ShieldAddress | null
}

export interface ShieldAddress {
  readonly chain: ChainDefinition
  readonly address: string
  readonly assetId: string
  readonly tokenId: string
  readonly name: string
  readonly symbol: string
  readonly decimals: number
}

export interface ShieldProviderContext {
  readonly account: AccountNetworksView | null
  readonly network: Network
  readonly facts?: NearMessageKeyFacts | null
  readonly enabledFlags?: readonly ChainFeatureFlagValue[]
  readonly keySource?: KeySource
}

export interface ShieldEligibility extends ShieldProviderContext {
  readonly operation: ShieldOperation
  readonly assetId?: string
  readonly asset?: ShieldFundingAsset
}

export interface ShieldSwapSourceContext extends ShieldProviderContext {
  readonly scope: AccountScope | null
}

export function matchesShieldScope({ account, network, scope }: ShieldSwapSourceContext): boolean {
  return Boolean(
    account?.walletId &&
    account.accountId &&
    scope?.walletId === account.walletId &&
    scope.accountId === account.accountId &&
    isAccountScopeForNetwork(scope, network)
  )
}
