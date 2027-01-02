import { normalizeGasStationBindingAddress } from './supported-chains'

export interface GasStationWithdrawAddress {
  readonly value: string
  readonly privacy: string
  readonly preferredForReceive?: boolean
}

/**
 * NEAR withdrawal binds and pays the current account identity. Named and bound
 * implicit accounts also store the same-key derived implicit receive address.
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
  const preferred = [
    ...new Set(
      addresses
        .filter(
          address => address.privacy === 'transparent' && address.preferredForReceive === true
        )
        .map(address => normalizeGasStationBindingAddress(family, address.value))
    )
  ]
  return preferred.length > 0 ? preferred : unique
}
