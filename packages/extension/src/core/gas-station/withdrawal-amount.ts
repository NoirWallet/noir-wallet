import { isAmountDraft, parsePositiveDisplayUnitAmount } from '@/lib/number-format'
import type { GasStationBalance } from './catalog-types'

export const WITHDRAW_USD_DECIMALS = 6

export function isGasStationWithdrawalAmountDraft(amount: string): boolean {
  return isAmountDraft(amount, WITHDRAW_USD_DECIMALS)
}

export function gasStationWithdrawAmountRaw(amount: string): string | null {
  return amount.endsWith('.') ? null : parsePositiveDisplayUnitAmount(amount, WITHDRAW_USD_DECIMALS)
}

export function gasStationWithdrawalIntentAmountRaw(amount: unknown): string | null {
  if (typeof amount !== 'string' || !/^(?:0|[1-9]\d{0,72})(?:\.\d{1,6})?$/.test(amount)) return null
  return gasStationWithdrawAmountRaw(amount)
}

function usdUnits(value: string, precision: 'truncate' | 'exact' = 'truncate'): bigint {
  if (
    precision === 'exact' &&
    (value.length > 80 || !/^-?(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value))
  ) {
    throw new Error('Invalid withdrawal amount')
  }
  const [whole, fraction = ''] = value.split('.')
  const negative = whole.startsWith('-')
  const magnitude =
    BigInt(negative ? whole.slice(1) : whole) * 10n ** BigInt(WITHDRAW_USD_DECIMALS) +
    BigInt(fraction.padEnd(WITHDRAW_USD_DECIMALS, '0').slice(0, WITHDRAW_USD_DECIMALS))
  return negative ? -magnitude : magnitude
}

export function canWithdrawGasStationAmount(
  amountRaw: string | null,
  balance: Pick<GasStationBalance, 'debt' | 'available'> | null,
  precision: 'truncate' | 'exact' = 'truncate'
): boolean {
  return (
    balance !== null &&
    amountRaw !== null &&
    usdUnits(balance.debt, precision) === 0n &&
    BigInt(amountRaw) <= usdUnits(balance.available, precision)
  )
}

export function requiresGasStationWithdrawalReview(
  amountRaw: string | null,
  maxUsd: string | undefined
): boolean {
  return amountRaw !== null && maxUsd !== undefined && BigInt(amountRaw) > usdUnits(maxUsd)
}
