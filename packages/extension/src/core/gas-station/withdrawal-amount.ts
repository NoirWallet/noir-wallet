import { isAmountDraft, parsePositiveDisplayUnitAmount } from '@/lib/number-format'
import type { GasStationBalance } from './catalog-types'

export const WITHDRAW_USD_DECIMALS = 6

export function isGasStationWithdrawalAmountDraft(amount: string): boolean {
  return isAmountDraft(amount, WITHDRAW_USD_DECIMALS)
}

export function gasStationWithdrawAmountRaw(amount: string): string | null {
  return amount.endsWith('.') ? null : parsePositiveDisplayUnitAmount(amount, WITHDRAW_USD_DECIMALS)
}

function usdUnits(value: string): bigint {
  const [whole, fraction = ''] = value.split('.')
  const negative = whole.startsWith('-')
  const magnitude =
    BigInt(negative ? whole.slice(1) : whole) * 10n ** BigInt(WITHDRAW_USD_DECIMALS) +
    BigInt(fraction.padEnd(WITHDRAW_USD_DECIMALS, '0').slice(0, WITHDRAW_USD_DECIMALS))
  return negative ? -magnitude : magnitude
}

export function canWithdrawGasStationAmount(
  amountRaw: string | null,
  balance: Pick<GasStationBalance, 'debt' | 'available'> | null
): boolean {
  return (
    balance !== null &&
    amountRaw !== null &&
    usdUnits(balance.debt) === 0n &&
    BigInt(amountRaw) <= usdUnits(balance.available)
  )
}

export function requiresGasStationWithdrawalReview(
  amountRaw: string | null,
  maxUsd: string | undefined
): boolean {
  return amountRaw !== null && maxUsd !== undefined && BigInt(amountRaw) > usdUnits(maxUsd)
}
