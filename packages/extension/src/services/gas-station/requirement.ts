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
  /** Gas budget of the transactions being funded, from `nearTransactionGasYocto`. */
  readonly transactionGas: string
}

/** Fixed Gas Station rate: 1000 Tgas costs 0.1 NEAR. */
const NEAR_TGAS_YOCTO = 100_000_000_000_000_000_000n
/** 0.12 NEAR kept available besides the gas of the current transactions. */
const NEAR_RESERVE_YOCTO = 120_000_000_000_000_000_000_000n
const NEAR_ACTION_TGAS = { swap: 600n, transfer: 60n } as const
const NEAR_EXTRA_TRANSACTION_TGAS = 100n

export type NearGasActionKind = keyof typeof NEAR_ACTION_TGAS

function parseNativeAmount(value: string): bigint {
  if (!NATIVE_AMOUNT.test(value)) throw new Error('Invalid native asset amount')
  return BigInt(value)
}

/** The largest transaction uses its action budget; every other one adds 100 Tgas. */
export function nearTransactionGasYocto(kind: NearGasActionKind, transactionCount = 1): string {
  if (!Number.isSafeInteger(transactionCount) || transactionCount < 1) {
    throw new Error('Invalid NEAR transaction count')
  }
  const tgas = NEAR_ACTION_TGAS[kind] + NEAR_EXTRA_TRANSACTION_TGAS * BigInt(transactionCount - 1)
  return (tgas * NEAR_TGAS_YOCTO).toString()
}

/**
 * Restores the 0.12 NEAR reserve and adds the transaction gas. The protocol prepays gas at a
 * higher minimum purchase price, so this does not guarantee that the sender can prepay it.
 * Attached deposits beyond the sender's balance are funded too, so the caller must refuse a
 * principal that Gas Station does not cover, such as a swap amount, before reaching this.
 */
export function calculateNearGasFunding(input: NearGasFundingRequirement): string {
  const available =
    parseNativeAmount(input.nativeBalance) - parseNativeAmount(input.nativePrincipal)
  const shortfall = available < NEAR_RESERVE_YOCTO ? NEAR_RESERVE_YOCTO - available : 0n
  return (shortfall + parseNativeAmount(input.transactionGas)).toString()
}

export interface NearDAppGasFundingRequirement {
  readonly nativeBalance: string
  /** Attached deposits only; storage is covered by `requiredNativeRaw`. */
  readonly depositsRaw: string
  /** Total gas units the batch may burn, protocol and attached combined. */
  readonly gasUnits: string
  /** deposits + storage reserve + maximum fee, as the broadcast balance check uses. */
  readonly requiredNativeRaw: string
}

export function nearDAppGasBudgetYocto(gasUnits: string): string {
  return (parseNativeAmount(gasUnits) * (NEAR_TGAS_YOCTO / 1_000_000_000_000n)).toString()
}

/**
 * dApp batch funding: the wallet's reserve-plus-gas rule, but never below what the protocol's
 * prepayment check still lacks. Unused prepaid gas refunds to the user's address in NEAR.
 */
export function calculateNearDAppGasFunding(input: NearDAppGasFundingRequirement): string {
  const gasBudget = nearDAppGasBudgetYocto(input.gasUnits)
  const wallet = BigInt(
    calculateNearGasFunding({
      nativeBalance: input.nativeBalance,
      nativePrincipal: input.depositsRaw,
      transactionGas: gasBudget
    })
  )
  const prepay = parseNativeAmount(input.requiredNativeRaw) - parseNativeAmount(input.nativeBalance)
  return (wallet > prepay ? wallet : prepay < 0n ? 0n : prepay).toString()
}

/**
 * NEAR needed to create an inactive implicit account and run its first transaction. The account
 * has nothing else to spend, so this covers the attached deposits and never falls below the gas
 * the protocol makes the sender prepay.
 */
export function calculateNearActivationFunding(input: {
  readonly attachedDeposits: string
  readonly maximumNetworkFee: string
  readonly transactionGas: string
}): string {
  const target = NEAR_RESERVE_YOCTO + parseNativeAmount(input.transactionGas)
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
