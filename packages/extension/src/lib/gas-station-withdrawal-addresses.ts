const NEAR_IMPLICIT_ACCOUNT_ID = /^[0-9a-f]{64}$/

export interface GasStationWithdrawAddress {
  readonly value: string
  readonly privacy: string
}

function normalizeWithdrawAddress(family: string, address: string): string {
  return family === 'evm' || family === 'near' ? address.toLowerCase() : address
}

function isNearImplicitAccountId(address: string): boolean {
  return NEAR_IMPLICIT_ACCOUNT_ID.test(address)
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
        .map(address => normalizeWithdrawAddress(family, address.value))
    )
  ]
  if (family !== 'near') return unique
  const named = unique.filter(address => !isNearImplicitAccountId(address))
  return named.length > 0 ? named : unique
}
