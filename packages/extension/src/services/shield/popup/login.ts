import { resolveShieldLoginKind, type ShieldLoginKind } from '@/core/accounts/confidential-identity'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { NEAR_MAINNET_CHAIN_ID } from '@/core/chains/near/near-portfolio-assets'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import { getShieldTransferChainIds } from './transfer'

export function accountShieldLoginKind(
  account: AccountNetworksView | null | undefined,
  facts?: NearMessageKeyFacts | null
): ShieldLoginKind {
  if (!account) return 'unavailable'
  return resolveShieldLoginKind(
    {
      walletSource: account.walletSource,
      accountIndex: account.accountIndex
    },
    facts
  )
}

export function nearShieldKeyUnsupported(
  account: AccountNetworksView | null | undefined,
  facts?: NearMessageKeyFacts | null
): boolean {
  return accountShieldLoginKind(account, facts) === 'near-key-unsupported'
}

function hasPreferredNearMainnetAddress(account: AccountNetworksView): boolean {
  return account.networks.some(
    network =>
      network.chain.family === 'near' &&
      network.chain.id === NEAR_MAINNET_CHAIN_ID &&
      network.addresses.some(address => address.preferredForReceive && address.value.length > 0)
  )
}

/**
 * Whether this account can connect NEAR Confidential Shield.
 * Mnemonic and imported EVM keys, plus EVM-only hardware, use the EVM chain
 * check. An imported NEAR key and a Ledger with NEAR use the NEAR address.
 */
export function canAuthorizeNearConfidentialShield(
  account: AccountNetworksView | null | undefined,
  mainnet: boolean,
  facts?: NearMessageKeyFacts | null
): boolean {
  if (!mainnet || !account) return false
  const kind = accountShieldLoginKind(account, facts)
  if (kind === 'near' || kind === 'near-ledger') return hasPreferredNearMainnetAddress(account)
  if (kind === 'evm') return getShieldTransferChainIds(account, true).length > 0
  return false
}
