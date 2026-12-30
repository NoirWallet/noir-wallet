import { inflateGasStationFunding } from '@/core/chains/evm/fee-selection'

export interface GasFundingRequirement {
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string
}

const NATIVE_AMOUNT = /^(0|[1-9]\d*)$/

export function inflateGasStationGasAmount(amount: string): string {
  if (!NATIVE_AMOUNT.test(amount)) throw new Error('Invalid native asset amount')
  return inflateGasStationFunding(BigInt(amount)).toString()
}

/** Native principal the wallet always pays. An explicit value covers deposits and call value. */
export function resolveNativePrincipalRaw(input: {
  readonly assetKind?: string | null
  readonly amountRaw?: string | null
  readonly nativePrincipalRaw?: string | null
}): string {
  if (input.nativePrincipalRaw != null) return input.nativePrincipalRaw
  return input.assetKind === 'native' ? (input.amountRaw ?? '0') : '0'
}

/** Native balance left for network fees after principal is deducted exactly once. */
export function remainingNativeRaw(
  nativeAvailableRaw: string | null | undefined,
  nativePrincipalRaw: string
): string | null {
  if (nativeAvailableRaw == null) return null
  if (!NATIVE_AMOUNT.test(nativeAvailableRaw) || !NATIVE_AMOUNT.test(nativePrincipalRaw)) {
    return nativeAvailableRaw
  }
  const remaining = BigInt(nativeAvailableRaw) - BigInt(nativePrincipalRaw)
  return remaining > 0n ? remaining.toString() : '0'
}

/** All amounts are native base units. Gas Station pays the full fee, never transaction principal. */
export function calculateGasFunding(input: GasFundingRequirement): string {
  const parse = (value: string): bigint => {
    if (!NATIVE_AMOUNT.test(value)) throw new Error('Invalid native asset amount')
    return BigInt(value)
  }
  const balance = parse(input.nativeBalance)
  const principal = parse(input.nativePrincipal)
  const fee = parse(input.maximumNetworkFee)
  if (balance < principal) throw new Error('Insufficient native balance for transaction principal')
  // Quote and fund 20% above the estimated fee so the later transaction still has gas.
  return inflateGasStationFunding(fee).toString()
}

export interface NearGasFundingRequirement {
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly gasPriceYocto: string
}

const NEAR_TGAS = 1_000_000_000_000n
const NEAR_GAS_STATION_TARGET_TGAS = 1_000n
const NEAR_GAS_STATION_BUFFER_TGAS = 100n

function parseNativeAmount(value: string): bigint {
  if (!NATIVE_AMOUNT.test(value)) throw new Error('Invalid native asset amount')
  return BigInt(value)
}

export function nearGasStationTgasCostYocto(tgas: bigint, gasPriceYocto: bigint): bigint {
  if (tgas <= 0n || gasPriceYocto <= 0n) throw new Error('Invalid native asset amount')
  return tgas * NEAR_TGAS * gasPriceYocto
}

/**
 * NEAR Gas Station tops the account up to 1000 Tgas at the spot gas price, or
 * adds 100 Tgas when that budget is already covered. The protocol's higher
 * minimum purchase price is not applied, so this is not a prepaid-gas guarantee.
 */
export function calculateNearGasFunding(input: NearGasFundingRequirement): string {
  const balance = parseNativeAmount(input.nativeBalance)
  const principal = parseNativeAmount(input.nativePrincipal)
  if (balance < principal) throw new Error('Insufficient native balance for transaction principal')
  const gasPrice = parseNativeAmount(input.gasPriceYocto)
  const available = balance - principal
  const target = nearGasStationTgasCostYocto(NEAR_GAS_STATION_TARGET_TGAS, gasPrice)
  const buffer = nearGasStationTgasCostYocto(NEAR_GAS_STATION_BUFFER_TGAS, gasPrice)
  return (available >= target ? buffer : target - available).toString()
}

/**
 * NEAR needed to create an inactive implicit account and run its first transaction. The account
 * has nothing else to spend, so this covers the attached deposits and never falls below the gas
 * the protocol makes the sender prepay.
 */
export function calculateNearActivationFunding(input: {
  readonly attachedDeposits: string
  readonly maximumNetworkFee: string
  readonly gasPriceYocto: string
}): string {
  const target = nearGasStationTgasCostYocto(
    NEAR_GAS_STATION_TARGET_TGAS,
    parseNativeAmount(input.gasPriceYocto)
  )
  const maximumFee = parseNativeAmount(input.maximumNetworkFee)
  const gas = maximumFee > target ? maximumFee : target
  return (gas + parseNativeAmount(input.attachedDeposits)).toString()
}

/**
 * Fees used to quote a Station freeze. EVM scales one standard-tier quote to the selected tier.
 * NEAR funds an exact top-up, so only that amount can be quoted, and nothing until it is known.
 */
export function resolveStationQuoteFees(input: {
  readonly chainId: string
  readonly walletFeeRaw: string | null
  readonly standardFeeAmountRaw?: string | null
  readonly nearFundingRaw: string | null
}): { readonly feeAmountRaw: string | null; readonly standardFeeAmountRaw: string | null } {
  if (input.chainId.startsWith('near:')) {
    return { feeAmountRaw: input.nearFundingRaw, standardFeeAmountRaw: null }
  }
  return {
    feeAmountRaw: input.walletFeeRaw,
    standardFeeAmountRaw: input.standardFeeAmountRaw ?? input.walletFeeRaw
  }
}

export function validateGasFundingRange(amount: string, minimum: string, maximum: string): boolean {
  if (![amount, minimum, maximum].every(value => NATIVE_AMOUNT.test(value))) return false
  const value = BigInt(amount)
  return value > 0n && value >= BigInt(minimum) && (maximum === '0' || value <= BigInt(maximum))
}

export function nearGasStationPreviewFundingAmount(input: {
  readonly nativeBalance: string
  readonly nativePrincipal: string
  readonly maximumNetworkFee: string | null
  readonly storageReserve?: string | null
  readonly attachedDeposits?: string | null
}): string | null {
  if (!input.maximumNetworkFee) return null
  try {
    const fee = calculateGasFunding({ ...input, maximumNetworkFee: input.maximumNetworkFee })
    return (
      BigInt(fee) +
      parseNativeAmount(input.storageReserve ?? '0') +
      parseNativeAmount(input.attachedDeposits ?? '0')
    ).toString()
  } catch {
    return null
  }
}
