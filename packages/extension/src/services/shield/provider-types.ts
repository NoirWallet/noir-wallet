import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { isAccountScopeForNetwork, type AccountScope } from '@/core/wallet/account-scope'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { ShieldFundingAsset } from '@/services/confidential/shield-transfer'
import type { KeySource, Network } from '@/types/wallet'

export type ShieldOperation = 'send' | 'receive' | 'swap' | 'shield' | 'unshield'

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
