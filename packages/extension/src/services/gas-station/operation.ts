import type { GasStationChain } from '@/core/gas-station/catalog-types'
import { getNearNetworkConfig } from '@/config/networks'
import { isBuiltinGasStationEvmChainId } from '@/core/gas-station/supported-chains'
import {
  calculateGasFunding,
  calculateNearGasFunding,
  validateGasFundingRange
} from './requirement'

/** An operation adapter supplies chain-specific fees, never signing material. */
export interface GasStationOperation {
  readonly scope: string
  readonly chain: string
  readonly chainId: string
  readonly sourceAddress: string | null
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string | null
  readonly storageReserve?: string | null
  readonly attachedDeposits?: string | null
  readonly feeLoading: boolean
  readonly supported: boolean
  readonly feeKey: string
}

export type GasStationOperationInput = Omit<GasStationOperation, 'chain' | 'supported'>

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
  return listed?.enabled && listed.gas_enabled ? listed : null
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
  const supported = listed?.chain_family === 'evm' || listed?.chain_family === 'near'
  return {
    chainId: input.chainId,
    chain: supported ? listed.chain : '',
    amount: input.amount,
    feeLoading: input.feeLoading,
    supported
  }
}

export function createGasStationOperation(
  input: GasStationOperationInput,
  chains?: readonly GasStationChain[] | null
): GasStationOperation {
  const listed = findGasEnabledStationChain(chains, input.chainId)
  const supported = listed?.chain_family === 'evm' || listed?.chain_family === 'near'
  return { ...input, chain: supported ? listed.chain : '', supported }
}

export function resolveGasStationFunding(
  chains: readonly GasStationChain[],
  operation: GasStationOperation
): { chain: GasStationChain; amount: string } | null {
  if (
    !operation.supported ||
    !operation.sourceAddress ||
    operation.feeLoading ||
    operation.maximumNetworkFee === null
  )
    return null
  const chain = findGasEnabledStationChain(chains, operation.chainId)
  if (!chain || chain.chain !== operation.chain) return null
  const amount =
    chain.chain_family === 'near'
      ? calculateNearGasFunding({
          nativeBalance: operation.nativeBalance,
          nativePrincipal: operation.nativePrincipal,
          maximumNetworkFee: operation.maximumNetworkFee,
          storageReserve: operation.storageReserve ?? '0',
          attachedDeposits: operation.attachedDeposits ?? '0'
        })
      : calculateGasFunding({
          nativeBalance: operation.nativeBalance,
          nativePrincipal: operation.nativePrincipal,
          maximumNetworkFee: operation.maximumNetworkFee
        })
  if (amount === '0') return null
  if (!validateGasFundingRange(amount, chain.gas_min_amount, chain.gas_max_amount)) return null
  return { chain, amount }
}
