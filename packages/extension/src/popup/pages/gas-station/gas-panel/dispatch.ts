import type { GasStationChain } from '../api/endpoints'
import { findGasEnabledStationChain } from './operation'

/** Solana and NEAR join this lookup when their fee adapters exist. */
export type GasStationFamily = 'evm' | 'solana' | 'near'

export interface GasStationTransactionSupport {
  readonly chainId?: string | null
  readonly family?: string | null
  readonly sourceDomain?: string | null
}

export function resolveGasStationFamily(
  chainId: string,
  chains: readonly GasStationChain[] | null | undefined
): GasStationFamily | null {
  const listed = findGasEnabledStationChain(chains, chainId)
  return listed?.chain_family === 'evm' ? 'evm' : null
}

/** Shield routes settle through NEAR Intents, so the wallet never broadcasts a Gas Station fee payment. */
export function supportsGasStation(
  transaction: GasStationTransactionSupport,
  chains: readonly GasStationChain[] | null | undefined
): boolean {
  if (!transaction.chainId) return false
  if (transaction.family != null && transaction.family !== 'evm') return false
  if (transaction.sourceDomain === 'shield') return false
  return resolveGasStationFamily(transaction.chainId, chains) !== null
}

export function defaultGasPayer(input: {
  readonly priority: boolean
  readonly supported: boolean
}): 'token' | 'station' {
  return input.priority && input.supported ? 'station' : 'token'
}

/** Token swaps cannot pay Gas from a zero native balance, including Incognito PEA accounts. */
export function preferGasStationWhenNativeEmpty(input: {
  readonly family?: string | null
  readonly assetKind?: string | null
  readonly nativeAvailableRaw?: string | null
}): boolean {
  return input.family === 'evm' && input.assetKind === 'token' && input.nativeAvailableRaw === '0'
}

export function swapFormStationPaysGas(input: {
  readonly supported: boolean
  readonly payer: 'token' | 'station'
  readonly nativeAvailableRaw?: string | null
}): boolean {
  if (!input.supported) return false
  return input.payer === 'station' || input.nativeAvailableRaw === '0'
}
