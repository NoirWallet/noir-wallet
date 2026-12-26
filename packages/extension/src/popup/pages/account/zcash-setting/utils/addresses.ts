import type { AccountNetworkView } from '@/services/account/account-networks-client'

export function replaceShieldedAddress(
  network: AccountNetworkView | null,
  shielded: string
): AccountNetworkView | null {
  if (!network) return network
  return {
    ...network,
    addresses: network.addresses.map(address =>
      address.privacy === 'shielded' ? { ...address, value: shielded } : address
    )
  }
}
