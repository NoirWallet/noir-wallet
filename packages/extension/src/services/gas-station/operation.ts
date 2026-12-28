import type { GasStationChain } from '@/core/gas-station/catalog-types'
import { getNearNetworkConfig } from '@/config/networks'
import {
  isBuiltinGasStationEvmChainId,
  supportsGasStationFunding
} from '@/core/gas-station/supported-chains'

/** Quote preview identity. `GET /gas-station/quote` takes only the chain and amount. */
export interface GasStationQuoteTarget {
  readonly chainId: string
  readonly chain: string
  readonly amount: string | null
  readonly feeLoading: boolean
  readonly supported: boolean
  readonly l1FeeWei?: string | null
}

/** Match a wallet chain ID to the Gas Station catalog entry advertised by `/chains`. */
export function findGasStationCatalogChain(
  chains: readonly GasStationChain[] | null | undefined,
  chainId: string
): GasStationChain | null {
  if (!chains || !chainId) return null
  const matches = chains.filter(chain => gasStationCatalogMatches(chain, chainId))
  return matches.length === 1 ? matches[0]! : null
}

export function findGasEnabledStationChain(
  chains: readonly GasStationChain[] | null | undefined,
  chainId: string
): GasStationChain | null {
  const listed = findGasStationCatalogChain(chains, chainId)
  return listed?.enabled && listed.gas_enabled && supportsGasStationFunding(listed.chain_family)
    ? listed
    : null
}

function gasStationCatalogMatches(chain: GasStationChain, chainId: string): boolean {
  if (chain.chain_family === 'near') {
    return (
      chain.chain === 'near' &&
      (chainId === getNearNetworkConfig('mainnet').chainId ||
        chainId === getNearNetworkConfig('testnet').chainId)
    )
  }
  if (chain.chain_family !== 'evm') return false
  const catalogChainId = `eip155:${chain.chain_id}`
  return isBuiltinGasStationEvmChainId(catalogChainId) && catalogChainId === chainId
}

export function createGasStationQuote(input: {
  readonly chainId: string
  readonly amount: string | null
  readonly feeLoading: boolean
  readonly chains?: readonly GasStationChain[] | null
}): GasStationQuoteTarget {
  const listed = findGasEnabledStationChain(input.chains, input.chainId)
  return {
    chainId: input.chainId,
    chain: listed?.chain ?? '',
    amount: input.amount,
    feeLoading: input.feeLoading,
    supported: !!listed
  }
}
