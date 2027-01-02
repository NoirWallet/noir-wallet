import {
  getEvmNetworkConfigs,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { getZcashChainId } from '@/core/chains/registry'
import type { Network } from '@/types/wallet'
import type { GasStationChain } from './catalog-types'

const bindingFamilies = ['evm', 'near', 'solana'] as const
export type GasStationBindFamily = (typeof bindingFamilies)[number]
export type GasStationBindingFamily = GasStationBindFamily | 'zec'

export function isGasStationBindFamily(family: string): family is GasStationBindFamily {
  return bindingFamilies.some(candidate => candidate === family)
}

export function normalizeGasStationBindingAddress(family: string, address: string): string {
  return family === 'evm' || family === 'near' || family === 'zec' ? address.toLowerCase() : address
}

export function supportsGasStationFunding(family: string): family is 'evm' | 'near' {
  return family === 'evm' || family === 'near'
}

const BUILTIN_EVM_CHAIN_IDS: ReadonlySet<string> = new Set(
  [...getEvmNetworkConfigs('mainnet'), ...getEvmNetworkConfigs('testnet')].map(
    config => config.chainId
  )
)

/** Map a Gas Station catalog entry onto the wallet chain ID used by the product registry. */
export function gasStationWalletChainId(chain: GasStationChain, network: Network): string | null {
  if (chain.chain_family === 'evm') return `eip155:${chain.chain_id}`
  if (chain.chain_family === 'near') return getNearNetworkConfig(network).chainId
  if (chain.chain_family === 'solana') {
    return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
  }
  if (chain.chain_family === 'zec') return getZcashChainId(network)
  return null
}

export function isBuiltinGasStationEvmChainId(chainId: string): boolean {
  return BUILTIN_EVM_CHAIN_IDS.has(chainId)
}

function supportedGasStationWalletChainIds(network: Network): ReadonlySet<string> {
  return new Set([
    getZcashChainId(network),
    getNearNetworkConfig(network).chainId,
    ...getEvmNetworkConfigs(network).map(config => config.chainId)
  ])
}

/** Keep only catalog entries for chains the current wallet build can operate. */
export function filterSupportedGasStationChains(
  chains: readonly GasStationChain[],
  network: Network
): GasStationChain[] {
  const supported = supportedGasStationWalletChainIds(network)
  return chains.filter(chain => {
    const chainId = gasStationWalletChainId(chain, network)
    return chainId !== null && supported.has(chainId)
  })
}

export function gasStationCatalogNetwork(network: string): Network {
  return network === 'testnet' ? 'testnet' : 'mainnet'
}
