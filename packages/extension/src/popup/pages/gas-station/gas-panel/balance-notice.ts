import { formatInsufficientBalance } from '@/lib/format'
import { english, type Translator } from '@/i18n/translator'
import { exceedsGasStationBalance } from '@/services/gas-station/fee-display'

/** Fee-only balance notice; transfer principal is checked by the owning form. */
export function resolveGasPayerBalanceNotice(
  input: {
    readonly payer: 'token' | 'station'
    readonly nativeSymbol: string
    readonly nativeAvailableRaw: string | null
    readonly feeRaw: string | null
    readonly l1FeeWei?: string | null
    readonly stationAvailable: string | null
    readonly stationFreezeUsd: string | null
  },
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
  if (!feeRaw || !/^\d+$/.test(feeRaw)) return null
  const totalFeeRaw =
    l1FeeWei && /^\d+$/.test(l1FeeWei) ? BigInt(feeRaw) + BigInt(l1FeeWei) : BigInt(feeRaw)
  const nativeInsufficient = nativeAvailableRaw !== null && BigInt(nativeAvailableRaw) < totalFeeRaw
  if (payer === 'station') {
    if (stationAvailable === '0') return t('gasStation.noStationBalance')
    if (
      stationAvailable !== null &&
      stationFreezeUsd !== null &&
      exceedsGasStationBalance(stationFreezeUsd, stationAvailable)
    )
      return t('gasStation.insufficientStationBalance')
    return null
  }
  if (!nativeInsufficient) return null
  const nativeNotice = formatInsufficientBalance(nativeSymbol)
  if (
    stationAvailable !== null &&
    (stationAvailable === '0' ||
      (stationFreezeUsd !== null && exceedsGasStationBalance(stationFreezeUsd, stationAvailable)))
  )
    return t('gasStation.nativeAndStationInsufficient', { notice: nativeNotice })
  return nativeNotice
}
