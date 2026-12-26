import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import type { KeySource, Network } from '@/types/wallet'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { ShieldProvider } from '@/services/portfolio/asset-domains'
import { canAuthorizeNearConfidentialShield } from '@/services/confidential/shield-login'
import { getShieldTransferChainIds } from '@/services/confidential/shield-transfer'
import { canSwapNativeShieldZec } from '@/services/confidential/shield-swap-zec-sources'
import { isIronwoodActiveAtHeight } from '@/services/confidential/shield-vault-display-icons'
import type { SHIELD_ACTIONS } from '@/services/confidential/shield-action-selection'
import type { ShieldZcashVaultEntry } from '@/services/confidential/shield-zcash-entry'

export type ShieldProviderAction = (typeof SHIELD_ACTIONS)[number]['action']

export function resolveCanManageNear(
  account: AccountNetworksView | null,
  network: Network,
  facts?: NearMessageKeyFacts | null
): boolean {
  return (
    canAuthorizeNearConfidentialShield(account, network === 'mainnet', facts) ||
    getShieldTransferChainIds(account, network === 'mainnet').length > 0
  )
}

export function resolveCanSpendNativeZec(
  hasZcashAccount: boolean,
  keySource: KeySource | undefined
): boolean {
  return hasZcashAccount && !getFundingSourceUnavailableReason(keySource, 'shielded')
}

export function resolveCanSwapNativeZec(input: {
  readonly account: AccountNetworksView | null
  readonly network: Network
  readonly enabledFlags: Parameters<typeof canSwapNativeShieldZec>[0]['enabledFlags']
  readonly keySource: KeySource | undefined
}): boolean {
  return canSwapNativeShieldZec(input)
}

export function resolveProviderAvailable(input: {
  readonly provider: ShieldProvider | null
  readonly zcashVaultEntry: ShieldZcashVaultEntry
  readonly canManageNear: boolean
  readonly nearEntryCount: number
}): boolean {
  if (input.provider === 'zcash-shield') return input.zcashVaultEntry.showVaultCard
  return input.provider === 'near-confidential' && (input.canManageNear || input.nearEntryCount > 0)
}

export function isShieldProviderActionDisabled(input: {
  readonly hasAccount: boolean
  readonly provider: ShieldProvider
  readonly action: ShieldProviderAction
  readonly canManageNear: boolean
  readonly canSpendNativeZec: boolean
  readonly hasZcashAccount: boolean
  readonly canSwapNativeZec: boolean
}): boolean {
  if (!input.hasAccount) return true
  if (input.provider === 'near-confidential') return !input.canManageNear
  if (input.action === 'send') return !input.canSpendNativeZec
  if (input.action === 'receive') return !input.hasZcashAccount
  return !input.canSwapNativeZec
}

export function shouldUseIronwoodDescription(
  provider: ShieldProvider,
  network: Network,
  zcashHeight: number
): boolean {
  return provider === 'zcash-shield' && isIronwoodActiveAtHeight(network, zcashHeight)
}
