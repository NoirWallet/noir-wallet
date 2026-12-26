import type { ChainDefinition } from '@/core/chains/registry'
import {
  isAccountNetworkEnabled,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { AccountData, WalletItem } from '@/types'

export function sameFamilies(
  left: readonly AccountNetworkFamily[],
  right: readonly AccountNetworkFamily[]
): boolean {
  return left.length === right.length && left.every(family => right.includes(family))
}

export function isManageableSoftwareWallet(wallet: WalletItem | undefined): wallet is WalletItem {
  return wallet !== undefined && (wallet.keySource === undefined || wallet.keySource === 'software')
}

export function resolveInitialFamilies(
  account: AccountData | undefined,
  available: readonly AccountNetworkFamily[]
): readonly AccountNetworkFamily[] {
  return available.filter(
    family => !!account && isAccountNetworkEnabled(account, DEFAULT_NETWORK, family)
  )
}

export function resolveSuggestedFamilies(
  available: readonly AccountNetworkFamily[],
  initial: readonly AccountNetworkFamily[],
  addFamily: AccountNetworkFamily | undefined
): readonly AccountNetworkFamily[] {
  return available.filter(family => initial.includes(family) || family === addFamily)
}

export function familiesChanged(
  available: readonly AccountNetworkFamily[],
  selected: readonly AccountNetworkFamily[],
  initial: readonly AccountNetworkFamily[]
): boolean {
  return available.some(family => selected.includes(family) !== initial.includes(family))
}

export function chainIdsForFamilies(
  chains: readonly ChainDefinition[],
  families: readonly AccountNetworkFamily[]
): readonly string[] {
  return chains.filter(chain => families.includes(chain.family)).map(chain => chain.id)
}
