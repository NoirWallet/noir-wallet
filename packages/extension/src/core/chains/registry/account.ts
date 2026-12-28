import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import type { ChainOperationAccount } from '../contracts/account'
import type { AddressGatedChainRegistry } from './feature-gated-registry'
import type { ChainFamily } from './capabilities'
import { parseChainId } from './caip2'

export function resolveChainAccount(
  chains: AddressGatedChainRegistry,
  account: ChainOperationAccount,
  family: ChainFamily
) {
  if (!account.enabled || !account.keyDomainId || !account.accountId) return undefined
  const chain = chains.get(parseChainId(account.chainId).id)
  if (
    !chain ||
    chain.family !== family ||
    (chain.network.kind !== account.network &&
      !(account.network === 'testnet' && chain.network.kind === 'devnet')) ||
    !keySourceSupportsChainFamily(account.source, family)
  )
    return undefined
  return chain
}
