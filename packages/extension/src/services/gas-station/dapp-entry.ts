import type { GasQuote } from './api/endpoints'
import { exceedsGasStationBalance, referenceTierFreezeUsd } from './fee-display'

export interface DAppStationFeeCoverInput {
  readonly quote: GasQuote | null
  readonly stationAvailableUsd: string | null
  /** Maximum network fee in native base units, already including the L1 data fee. */
  readonly feeRaw: string
  readonly standardFeeRaw: string | null
  readonly nativeDecimals: number
}

/**
 * Incognito entry rule shared with the gas panel: the Station balance must cover the
 * quoted freeze for this network fee. Anything unknown keeps the legacy funding flow.
 */
export function stationCoversDAppNetworkFee(input: DAppStationFeeCoverInput): boolean {
  if (!input.quote || !input.stationAvailableUsd || !input.standardFeeRaw) return false
  const freezeUsd = referenceTierFreezeUsd(
    input.feeRaw,
    input.standardFeeRaw,
    null,
    input.quote,
    input.nativeDecimals
  )
  if (!freezeUsd) return false
  return !exceedsGasStationBalance(freezeUsd, input.stationAvailableUsd)
}
