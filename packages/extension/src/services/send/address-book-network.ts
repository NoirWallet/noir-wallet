import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'
import type { AddressBookContact } from '@/core/address-book/address-book'
import {
  ALL_EVM_NETWORKS_CHAIN_ID,
  ALL_EVM_NETWORKS_NAME,
  getAddressBookCapability,
  getAddressBookFamily
} from '@/core/address-book/chain-capabilities'

export interface AddressBookNetworkChoice {
  readonly chainId: string
  readonly name: string
  readonly family: AddressBookContact['chainFamily']
  readonly iconChain?: string
}

export const ALL_EVM_NETWORKS_CHOICE: AddressBookNetworkChoice = {
  chainId: ALL_EVM_NETWORKS_CHAIN_ID,
  name: ALL_EVM_NETWORKS_NAME,
  family: 'evm'
}

export function getAddressBookContactIconChain(contact: AddressBookContact): string {
  return contact.chainId === ALL_EVM_NETWORKS_CHAIN_ID
    ? 'evm'
    : resolveChainIconAlias(contact.chainFamily, contact.networkName, contact.chainId)
}

export function getAddressBookNetworkChoice(chainId: string): AddressBookNetworkChoice | null {
  const family = getAddressBookFamily(chainId)
  if (!family) return null
  const network = getAddressBookCapability(family).getNetwork(chainId, DEFAULT_NETWORK)
  return network ? { chainId, family, ...network } : null
}

export function getAddressBookNetworkChoices(
  catalog: AccountNetworksCatalogView | null,
  surface: 'recipient' | 'settings' = 'recipient'
): readonly AddressBookNetworkChoice[] {
  const choices = new Map<string, AddressBookNetworkChoice>()
  const sharedChoices = new Map<string, AddressBookNetworkChoice>()
  for (const account of catalog?.accounts ?? []) {
    for (const { chain } of account.networks) {
      const family = getAddressBookFamily(chain.id)
      if (!family || family !== chain.family) continue
      const capability = getAddressBookCapability(family)
      if (surface === 'settings' && !capability.showInSettings) continue
      const { sharedScope } = capability
      const choice =
        getAddressBookNetworkChoice(chain.id) ??
        (sharedScope
          ? {
              chainId: chain.id,
              name: chain.displayName,
              family,
              iconChain: resolveChainIconAlias(family, chain.displayName, chain.id)
            }
          : null)
      if (!choice) continue
      choices.set(choice.chainId, choice)
      if (sharedScope) {
        sharedChoices.set(sharedScope.chainId, {
          chainId: sharedScope.chainId,
          name: sharedScope.name,
          family
        })
      }
    }
  }
  for (const [chainId, choice] of sharedChoices) choices.set(chainId, choice)
  return [...choices.values()]
}

export function resolveAddressBookNetwork(
  address: string,
  networks: readonly AddressBookNetworkChoice[]
): AddressBookNetworkChoice | null {
  const value = address.trim()
  for (const network of networks) {
    const family = getAddressBookFamily(network.chainId)
    if (!family || family !== network.family) continue
    const capability = getAddressBookCapability(family)
    const { sharedScope } = capability
    try {
      if (sharedScope) {
        sharedScope.parseAddress(value)
        return getAddressBookNetworkChoice(sharedScope.chainId)
      }
      if (!capability.getNetwork(network.chainId, DEFAULT_NETWORK)) continue
      capability.parseAddress(value, network.chainId, DEFAULT_NETWORK)
      return network
    } catch {
      continue
    }
  }
  return null
}
