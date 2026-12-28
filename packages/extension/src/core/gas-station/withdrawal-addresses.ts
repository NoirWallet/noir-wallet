import { isNearImplicitAccountId } from '@/core/chains/near/identifiers'
import { normalizeGasStationBindingAddress } from './supported-chains'

export interface GasStationWithdrawAddress {
  readonly value: string
  readonly privacy: string
}

/**
 * Named NEAR accounts also store the same-key implicit receive address.
 * Withdrawal binds and pays only the current named account. Implicit-only
 * wallets keep that implicit identity because it is the account itself.
 */
export function selectGasStationWithdrawAddresses(
  family: string,
  addresses: readonly GasStationWithdrawAddress[]
): string[] {
  const unique = [
    ...new Set(
      addresses
        .filter(address => address.privacy === 'transparent')
        .map(address => normalizeGasStationBindingAddress(family, address.value))
    )
  ]
  if (family !== 'near') return unique
  const named = unique.filter(address => !isNearImplicitAccountId(address))
  return named.length > 0 ? named : unique
}
