import type { AvailableChainAccount } from '@/core/accounts/application'
import type { AccountId } from '@/core/accounts/domain'
import type {
  ReceiveTargetFamily,
  ReceiveTargetSelection
} from '@/core/chains/contracts/receive-target'
import type { KeyDomainId } from '@/core/keyring/domain'
import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'

export interface ReceiveAccountScope {
  readonly keyDomainId: KeyDomainId
  readonly accountId: AccountId
}

export type ReceiveTargetSelector<Family extends ReceiveTargetFamily> = (
  account: AvailableChainAccount,
  scope: ReceiveAccountScope
) => Promise<ReceiveTargetSelection<Family>>

export function selectPreferredReceiveAddress({ chain, addresses }: AvailableChainAccount) {
  const address = addresses.find(candidate => candidate.preferredForReceive)
  if (!address) throw new Error('Active ChainAccount has no preferred receive Address')
  if (address.scheme !== chain.family) {
    throw new Error(
      `Active ${CHAIN_FAMILY_POLICY[chain.family].label} receive scheme is unavailable`
    )
  }
  return { address: address.value }
}
