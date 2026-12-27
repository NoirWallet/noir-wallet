import {
  isAccountNetworkEnabled,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { accountNetworkLabel } from '@/services/account/account-network-presentation'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { AccountData, Network, WalletItem } from '@/types'

export type AddressMode = 'public' | 'private'

export function missingFamilyRowLabel(family: AccountNetworkFamily): string {
  if (family === 'evm') return 'Ethereum & EVM'
  if (family === 'zcash') return 'Zcash'
  return family.toUpperCase()
}

export function missingManageableFamilies(input: {
  readonly wallet: WalletItem | undefined
  readonly account: AccountData | undefined
  readonly network: Network
  readonly availableFamilies: readonly AccountNetworkFamily[]
  readonly query: string
}): readonly AccountNetworkFamily[] {
  const { wallet, account } = input
  if (!wallet || !account || (wallet.keySource !== undefined && wallet.keySource !== 'software'))
    return []
  const query = input.query.trim().toLowerCase()
  return input.availableFamilies.filter(
    family =>
      !isAccountNetworkEnabled(account, input.network, family) &&
      (!query || missingFamilyRowLabel(family).toLowerCase().includes(query))
  )
}

export function groupVisibleNetworks(input: {
  readonly networks: readonly AccountNetworkView[]
  readonly incognitoNetworks: readonly AccountNetworkView[]
  readonly addressMode: AddressMode
  readonly query: string
}) {
  const query = input.query.trim().toLowerCase()
  const visible =
    input.addressMode === 'private'
      ? [
          ...input.networks.filter(entry => entry.chain.family === 'zcash'),
          ...input.incognitoNetworks
        ]
      : input.networks
  const filtered = visible.filter(
    network =>
      !query ||
      `${accountNetworkLabel(network)} ${network.chain.displayName}`.toLowerCase().includes(query)
  )
  const evm = filtered.filter(network => network.chain.family === 'evm')
  const other = filtered.filter(network => network.chain.family !== 'evm')
  const otherChains = other.filter(network => network.chain.family !== 'zcash')
  return {
    filtered,
    zcash: other.filter(network => network.chain.family === 'zcash'),
    evm,
    otherChains,
    showOtherChains: evm.length > 0 || otherChains.length > 0
  }
}
