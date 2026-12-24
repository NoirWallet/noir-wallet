import Big from '@/lib/big'
import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import { inflateGasStationGasAmount } from './requirement'
import type { GasQuote } from '../api/endpoints'

const integer = (value: string) => /^(0|[1-9]\d*)$/.test(value)
const decimal = (value: string) => /^\d+(?:\.\d+)?$/.test(value)

export function fixedFour(value: string): string {
  if (!decimal(value)) throw new Error('Invalid fee amount')
  return new Big(value).toFixed(4, Big.roundHalfUp)
}

/** Form rows show the same four-decimal USD quote as the Gas Station panel. */
export function formatGasStationFeeUsd(value: string | null | undefined): string {
  if (!value || !decimal(value)) return '—'
  return `$${fixedFour(value)}`
}

export function feeGwei(feeWei: string, gasLimit: string): string | null {
  if (!integer(feeWei) || !integer(gasLimit) || gasLimit === '0') return null
  return `${new Big(feeWei).div(gasLimit).div('1000000000').toFixed(4, Big.roundHalfUp)} Gwei`
}

export function exceedsGasStationBalance(cost: string, available: string): boolean {
  if (!decimal(cost) || !decimal(available)) return false
  return new Big(cost).gt(available)
}

export function gasTokenUsd(
  amountWei: string,
  decimals: number,
  nativePriceUsd: string
): string | null {
  if (
    !integer(amountWei) ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    !decimal(nativePriceUsd)
  )
    return null
  return new Big(amountWei).div(new Big(10).pow(decimals)).times(nativePriceUsd).toFixed()
}

/** Reference quotes are display estimates only; a selected fee needs its own review quote. */
export function referenceTierFreezeUsd(
  tierFeeWei: string,
  standardFeeWei: string,
  l1FeeWei: string | null | undefined,
  quote: GasQuote,
  decimals: number
): string | null {
  if (!integer(tierFeeWei) || !integer(standardFeeWei)) return null
  const tierAmount = inflateGasStationGasAmount(addEvmL1FeeWei(tierFeeWei, l1FeeWei))
  const referenceAmount = inflateGasStationGasAmount(addEvmL1FeeWei(standardFeeWei, l1FeeWei))
  return indicativeFreezeUsd(tierAmount, referenceAmount, quote, decimals)
}
export function indicativeFreezeUsd(
  amount: string,
  selectedAmount: string,
  quote: GasQuote,
  decimals: number
): string | null {
  if (
    !integer(amount) ||
    !integer(selectedAmount) ||
    !decimal(quote.price) ||
    !decimal(quote.estimated_freeze_usd) ||
    !decimal(quote.freeze_buffer_rate) ||
    !decimal(quote.service_fee_rate) ||
    !Number.isInteger(decimals) ||
    decimals < 0
  )
    return null
  const scale = new Big(10).pow(decimals)
  const factor = new Big(1).plus(quote.freeze_buffer_rate).plus(quote.service_fee_rate)
  const selectedValue = new Big(selectedAmount).div(scale).times(quote.price).times(factor)
  const overhead = new Big(quote.estimated_freeze_usd).minus(selectedValue)
  const amountValue = new Big(amount).div(scale).times(quote.price).times(factor).plus(overhead)
  return (amountValue.lt(0) ? new Big(0) : amountValue).toFixed()
}
