export interface GasStationWithdrawAddress {
  readonly value: string
  readonly privacy: string
  readonly preferredForReceive?: boolean
}

function normalizeWithdrawAddress(family: string, address: string): string {
  return family === 'evm' || family === 'near' ? address.toLowerCase() : address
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
        .map(address => normalizeWithdrawAddress(family, address.value))
    )
  ]
  if (family !== 'near') return unique
  const preferred = [
    ...new Set(
      addresses
        .filter(
          address => address.privacy === 'transparent' && address.preferredForReceive === true
        )
        .map(address => normalizeWithdrawAddress(family, address.value))
    )
  ]
  return preferred.length > 0 ? preferred : unique
}
