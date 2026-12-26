import {
  isAccountNetworkEnabled,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { accountNetworkLabel } from '@/services/account/account-network-presentation'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { AccountData, Network, WalletItem } from '@/types'
import type { AddressMode } from './scope'

export type VisibleNetworkGroups = {
  readonly filtered: readonly AccountNetworkView[]
  readonly zcash: readonly AccountNetworkView[]
  readonly evm: readonly AccountNetworkView[]
  readonly otherChains: readonly AccountNetworkView[]
  readonly showOtherChains: boolean
  readonly firstEvm: AccountNetworkView | undefined
  readonly evmAddress: string | undefined
}

export function canManageSoftwareNetworks(
  wallet: WalletItem | undefined,
  account: AccountData | undefined
): boolean {
  return (
    Boolean(wallet && account) &&
    (wallet?.keySource === undefined || wallet.keySource === 'software')
  )
}

export function missingFamilyRowLabel(family: AccountNetworkFamily): string {
  if (family === 'evm') return 'Ethereum & EVM'
  if (family === 'zcash') return 'Zcash'
  return family.toUpperCase()
}

export function missingManageableFamilies(input: {
  readonly canManage: boolean
  readonly account: AccountData | undefined
  readonly network: Network
  readonly availableFamilies: readonly AccountNetworkFamily[]
  readonly query: string
}): readonly AccountNetworkFamily[] {
  if (!input.canManage || !input.account) return []
  const query = input.query.trim().toLowerCase()
  return input.availableFamilies.filter(
    family =>
      !isAccountNetworkEnabled(input.account!, input.network, family) &&
      (!query || missingFamilyRowLabel(family).toLowerCase().includes(query))
  )
}

export function filterVisibleNetworks(input: {
  readonly networks: readonly AccountNetworkView[]
  readonly incognitoNetworks: readonly AccountNetworkView[]
  readonly addressMode: AddressMode
  readonly query: string
}): readonly AccountNetworkView[] {
  const query = input.query.trim().toLowerCase()
  const visible =
    input.addressMode === 'private'
      ? [
          ...input.networks.filter(entry => entry.chain.family === 'zcash'),
          ...input.incognitoNetworks
        ]
      : input.networks
  return visible.filter(
    network =>
      !query ||
      `${accountNetworkLabel(network)} ${network.chain.displayName}`.toLowerCase().includes(query)
  )
}

export function groupVisibleNetworks(
  filtered: readonly AccountNetworkView[],
  addressMode: AddressMode
): VisibleNetworkGroups {
  const evm = filtered.filter(network => network.chain.family === 'evm')
  const other = filtered.filter(network => network.chain.family !== 'evm')
  const otherChains = other.filter(network => network.chain.family !== 'zcash')
  const firstEvm = evm[0]
  return {
    filtered,
    zcash: other.filter(network => network.chain.family === 'zcash'),
    evm,
    otherChains,
    showOtherChains: evm.length > 0 || otherChains.length > 0,
    firstEvm,
    evmAddress: firstEvm
      ? addressMode === 'private'
        ? firstEvm.privateExecutionAddress
        : firstEvm.addresses[0]?.value
      : undefined
  }
}
