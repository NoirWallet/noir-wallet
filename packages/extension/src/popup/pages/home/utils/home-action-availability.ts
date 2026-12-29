import { resolveShieldLoginKind } from '@/core/accounts/confidential-identity'
import {
  getNetworkExecutionCapabilities,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import { CHAIN_FAMILY_POLICY, type ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import type { AccountData } from '@/types'
import { privateIdentityPolicy } from '@/core/accounts/execution-identity'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { isSwapNetworkEnabled } from '@/services/swap/swap-catalog-loading'
import { getPrivateMoveAvailability } from '@/services/workflows/private-balance-transfer'

export interface HomeActionAvailability {
  readonly canDepositWithdraw: boolean
  readonly canDepositWithdrawNear: boolean
  readonly canSwapPublic: boolean
  readonly canSwapPrivate: boolean
}

export function resolveHomeSupportsSwap(
  account: AccountNetworksView | null,
  currentAccount: AccountData | null,
  accountNetworksLoading: boolean
): boolean {
  return (
    account?.networks.some(({ chain }) => CHAIN_FAMILY_POLICY[chain.family]?.portfolio.swap) ??
    (Boolean(currentAccount) || accountNetworksLoading)
  )
}

export function resolveHomeActionAvailability(input: {
  readonly account: AccountNetworksView | null
  readonly mainnet: boolean
  readonly evmOperationsEnabled: boolean
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly nearMessageKey?: NearMessageKeyFacts | null
}): HomeActionAvailability {
  const { account } = input
  if (!account) {
    return {
      canDepositWithdraw: false,
      canDepositWithdrawNear: false,
      canSwapPublic: false,
      canSwapPrivate: false
    }
  }
  const network = input.mainnet ? 'mainnet' : 'testnet'
  const canSwapPublic = account.networks.some(
    ({ chain }) =>
      isSwapNetworkEnabled(chain, input.enabledFlags) &&
      getNetworkExecutionCapabilities(account, chain.id, 'main', network).transaction
  )
  const blockNearIntents =
    resolveShieldLoginKind(
      { walletSource: account.walletSource, accountIndex: account.accountIndex },
      input.nearMessageKey
    ) === 'near-key-unsupported'
  const move = getPrivateMoveAvailability({ ...input, account, intentsBlocked: blockNearIntents })
  return {
    canDepositWithdraw: move.direct || move.intent,
    canDepositWithdrawNear: move.intent,
    canSwapPublic,
    canSwapPrivate: move.transactionNetworks.some(
      ({ chain }) =>
        isSwapNetworkEnabled(chain, input.enabledFlags) &&
        !(blockNearIntents && privateIdentityPolicy(chain)?.transfer === 'intent')
    )
  }
}
