import { formatInsufficientBalance } from '@/lib/format'
import { english, type Translator } from '@/i18n/translator'
import { exceedsGasStationBalance } from '@/services/gas-station/fee-display'

export interface GasPayerBalanceInput {
  readonly payer: 'token' | 'station'
  readonly nativeSymbol: string
  readonly nativeAvailableRaw: string | null
  readonly feeRaw: string | null
  readonly l1FeeWei?: string | null
  readonly stationAvailable: string | null
  readonly stationFreezeUsd: string | null
}

function totalFeeRaw(feeRaw: string | null, l1FeeWei?: string | null): bigint | null {
  if (!feeRaw || !/^\d+$/.test(feeRaw)) return null
  return l1FeeWei && /^\d+$/.test(l1FeeWei) ? BigInt(feeRaw) + BigInt(l1FeeWei) : BigInt(feeRaw)
}

function nativeFeeInsufficient(
  nativeAvailableRaw: string | null,
  feeRaw: string | null,
  l1FeeWei?: string | null
): boolean {
  const total = totalFeeRaw(feeRaw, l1FeeWei)
  return total !== null && nativeAvailableRaw !== null && BigInt(nativeAvailableRaw) < total
}

function stationFeeInsufficient(
  stationAvailable: string | null,
  stationFreezeUsd: string | null
): boolean {
  if (stationAvailable === '0') return true
  return (
    stationAvailable !== null &&
    stationFreezeUsd !== null &&
    exceedsGasStationBalance(stationFreezeUsd, stationAvailable)
  )
}

function stationFeeSufficient(
  stationAvailable: string | null,
  stationFreezeUsd: string | null
): boolean {
  return (
    stationAvailable !== null &&
    stationAvailable !== '0' &&
    stationFreezeUsd !== null &&
    !exceedsGasStationBalance(stationFreezeUsd, stationAvailable)
  )
}

/** Fee-only balance notice; transfer principal is checked by the owning form. */
export function resolveGasPayerBalanceNotice(
  input: GasPayerBalanceInput,
  t: Translator = english
): string | null {
  const {
    payer,
    nativeSymbol,
    nativeAvailableRaw,
    feeRaw,
    l1FeeWei,
    stationAvailable,
    stationFreezeUsd
  } = input
  if (!totalFeeRaw(feeRaw, l1FeeWei)) return null
  if (payer === 'station') {
    if (stationAvailable === '0') return t('gasStation.noStationBalance')
    if (stationFeeInsufficient(stationAvailable, stationFreezeUsd))
      return t('gasStation.insufficientStationBalance')
    return null
  }
  if (!nativeFeeInsufficient(nativeAvailableRaw, feeRaw, l1FeeWei)) return null
  const nativeNotice = formatInsufficientBalance(nativeSymbol)
  if (stationFeeInsufficient(stationAvailable, stationFreezeUsd))
    return t('gasStation.nativeAndStationInsufficient', { notice: nativeNotice })
  return nativeNotice
}

/** Input pages no longer choose a payer, so Continue is blocked only when neither payer can cover the fee. */
export function resolveFormGasPayerBalanceNotice(
  input: Omit<GasPayerBalanceInput, 'payer'> & { readonly gasStationSupported: boolean },
  t: Translator = english
): string | null {
  if (!input.gasStationSupported) {
    return resolveGasPayerBalanceNotice({ ...input, payer: 'token' }, t)
  }
  if (!nativeFeeInsufficient(input.nativeAvailableRaw, input.feeRaw, input.l1FeeWei)) return null
  if (!stationFeeInsufficient(input.stationAvailable, input.stationFreezeUsd)) return null
  return t('gasStation.nativeAndStationInsufficient', {
    notice: formatInsufficientBalance(input.nativeSymbol)
  })
}

/** Keep an explicit choice so its balance notice stays visible; otherwise use a payer with funds. */
export function resolveContinueGasPayer(input: {
  readonly supported: boolean
  readonly userSelected?: boolean
  readonly payer: 'token' | 'station'
  readonly nativeAvailableRaw: string | null
  readonly feeRaw: string | null
  readonly l1FeeWei?: string | null
  readonly stationAvailable: string | null
  readonly stationFreezeUsd: string | null
}): 'token' | 'station' {
  if (!input.supported) return 'token'
  if (input.userSelected) return input.payer
  const nativeOk = !nativeFeeInsufficient(input.nativeAvailableRaw, input.feeRaw, input.l1FeeWei)
  const stationOk = stationFeeSufficient(input.stationAvailable, input.stationFreezeUsd)
  if (input.payer === 'station' && (stationOk || !nativeOk)) return 'station'
  if (input.payer === 'token' && (nativeOk || !stationOk)) return 'token'
  if (nativeOk) return 'token'
  if (stationOk) return 'station'
  return input.payer
}
