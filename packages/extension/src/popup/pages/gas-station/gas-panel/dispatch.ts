import { supportsGasStationSigning, type GasStationSigningSource } from '@/lib/gas-station-signing'
import type { GasStationChain } from '../api/endpoints'
import { findGasEnabledStationChain } from './operation'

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
  return listed?.chain_family === 'evm' || listed?.chain_family === 'near'
    ? listed.chain_family
    : null
}

/** Shield routes settle through NEAR Intents, so the wallet never broadcasts a Gas Station fee payment. */
export function supportsGasStation(
  transaction: GasStationTransactionSupport,
  chains: readonly GasStationChain[] | null | undefined
): boolean {
  if (!transaction.chainId) return false
  if (transaction.family != null && transaction.family !== 'evm' && transaction.family !== 'near')
    return false
  if (transaction.sourceDomain === 'shield') return false
  return resolveGasStationFamily(transaction.chainId, chains) !== null
}

/** Hardware wallets cannot sign Gas Station requests, so they never show the gas panel. */
export function supportsGasStationAccount(
  transaction: GasStationTransactionSupport,
  chains: readonly GasStationChain[] | null | undefined,
  walletSource: GasStationSigningSource
): boolean {
  return supportsGasStationSigning(walletSource) && supportsGasStation(transaction, chains)
}

export function defaultGasPayer(input: {
  readonly priority: boolean
  readonly supported: boolean
}): 'token' | 'station' {
  return input.priority && input.supported ? 'station' : 'token'
}

export function swapFormStationPaysGas(input: {
  readonly supported: boolean
  readonly payer: 'token' | 'station'
}): boolean {
  return input.supported && input.payer === 'station'
}
