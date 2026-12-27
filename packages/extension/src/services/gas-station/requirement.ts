import { inflateGasStationFunding } from '@/infrastructure/chains/evm/evm-fee-tier'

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
  readonly maximumNetworkFee: string
  readonly storageReserve: string
  readonly attachedDeposits: string
}

/** NEAR funding covers inflated network fee, storage reserve, and attached deposits. */
export function calculateNearGasFunding(input: NearGasFundingRequirement): string {
  const parse = (value: string): bigint => {
    if (!NATIVE_AMOUNT.test(value)) throw new Error('Invalid native asset amount')
    return BigInt(value)
  }
  const balance = parse(input.nativeBalance)
  const principal = parse(input.nativePrincipal)
  const fee = parse(input.maximumNetworkFee)
  const reserve = parse(input.storageReserve)
  const deposits = parse(input.attachedDeposits)
  if (balance < principal) throw new Error('Insufficient native balance for transaction principal')
  return (inflateGasStationFunding(fee) + reserve + deposits).toString()
}

export function validateGasFundingRange(amount: string, minimum: string, maximum: string): boolean {
  const value = BigInt(amount)
  return (
    value > 0n &&
    (BigInt(minimum) === 0n || value >= BigInt(minimum)) &&
    (BigInt(maximum) === 0n || value <= BigInt(maximum))
  )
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
    return calculateNearGasFunding({
      nativeBalance: input.nativeBalance,
      nativePrincipal: input.nativePrincipal,
      maximumNetworkFee: input.maximumNetworkFee,
      storageReserve: input.storageReserve ?? '0',
      attachedDeposits: input.attachedDeposits ?? '0'
    })
  } catch {
    return null
  }
}
