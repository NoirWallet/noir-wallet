import {
  mergeShieldedReceiveAddressHistory,
  shieldedReceiveAddress
} from '@/core/wallet/shielded-address-history'
import type { AccountAddresses, AccountData, Network } from '@/types'

export function applyShieldedAddressRotation(
  account: AccountData,
  network: Network,
  next: Pick<AccountAddresses, 'shielded' | 'fullUnified'>
) {
  const addresses = { ...account.addresses, ...next }
  const history = account.networkShieldedReceiveAddressHistory
  return {
    addresses,
    networkShieldedReceiveAddressHistory: {
      ...history,
      [network]: mergeShieldedReceiveAddressHistory(history?.[network], [
        shieldedReceiveAddress(account.addresses),
        shieldedReceiveAddress(addresses)
      ])
    }
  }
}
