import {
  groupAccountNetworksForDisplay,
  type AccountNetworkDisplayGroup
} from '@/services/account/account-network-presentation'
import type {
  AccountNetworksView,
  AccountNetworkView
} from '@/services/account/account-networks-client'

export type BitcoinAddressType = 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' | 'p2tr'

export const BITCOIN_TYPES = Object.freeze([
  ['p2wpkh', 'Native SegWit'],
  ['p2pkh', 'Legacy'],
  ['p2sh-p2wpkh', 'Nested SegWit'],
  ['p2tr', 'Taproot']
] as const)

export type ExportCatalogAccount = {
  readonly hardware: boolean
  readonly networks: readonly AccountNetworkView[]
}

export function exportableNetworks(account: AccountNetworksView | undefined): ExportCatalogAccount {
  const hardware = account?.walletSource.kind === 'hardware'
  const supported =
    account?.networks.filter(
      network =>
        network.chain.family === 'evm' ||
        network.chain.family === 'bitcoin' ||
        network.chain.family === 'solana' ||
        network.chain.family === 'near'
    ) ?? []
  return {
    hardware,
    networks: hardware ? supported.filter(network => network.chain.family === 'near') : supported
  }
}

export function resolveSelectedChainId(
  networks: readonly AccountNetworkView[],
  current: string
): string {
  return networks.some(network => network.chain.id === current)
    ? current
    : (networks[0]?.chain.id ?? '')
}

export function resolveSelectedGroup(
  networks: readonly AccountNetworkView[],
  chainId: string
): {
  readonly groups: readonly AccountNetworkDisplayGroup[]
  readonly selectedGroup: AccountNetworkDisplayGroup | undefined
  readonly selected: AccountNetworkView | undefined
  readonly selectedLabel: string | undefined
  readonly hasNear: boolean
} {
  const groups = groupAccountNetworksForDisplay(networks)
  const selectedGroup = groups.find(group =>
    group.networks.some(network => network.chain.id === chainId)
  )
  return {
    groups,
    selectedGroup,
    selected: selectedGroup?.networks[0],
    selectedLabel:
      selectedGroup?.family === 'evm' ? 'EVM' : selectedGroup?.networks[0]?.chain.displayName,
    hasNear: networks.some(network => network.chain.family === 'near')
  }
}
