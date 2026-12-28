import { resolveShieldLoginKind } from '@/core/accounts/confidential-identity'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/services/account/account-networks-client'
import { CHAIN_FAMILY_POLICY, type ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import type { AccountData } from '@/types'
import { privateIdentityPolicy } from '@/core/accounts/execution-identity'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { getNearMoveChainIds } from '@/core/chains/near/near-incognito-move'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { isSwapNetworkEnabled } from '@/services/swap/swap-catalog-loading'
import { getPrivateTransferChainIds } from '@/services/workflows/private-balance-transfer'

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
  const canMoveEvm =
    input.evmOperationsEnabled && getPrivateTransferChainIds(account, input.mainnet).length > 0
  const network = input.mainnet ? 'mainnet' : 'testnet'
  const { transactionNetworks } = getIncognito(account, network)
  const moveChains = getNearMoveChainIds({
    account,
    mainnet: input.mainnet,
    enabledFlags: input.enabledFlags
  })
  const canMoveNear = transactionNetworks.some(({ chain }) => moveChains.includes(chain.id))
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
  return {
    canDepositWithdraw: canMoveEvm || (canMoveNear && !blockNearIntents),
    canDepositWithdrawNear: canMoveNear && !blockNearIntents,
    canSwapPublic,
    canSwapPrivate: transactionNetworks.some(
      ({ chain }) =>
        isSwapNetworkEnabled(chain, input.enabledFlags) &&
        !(blockNearIntents && privateIdentityPolicy(chain)?.transfer === 'intent')
    )
  }
}
