import { GasStationError } from './errors'
import type { GasStationApi, GasQuote } from './api/endpoints'
import { inflateGasStationGasAmount } from './requirement'

export interface GasStationQuoteRequest {
  readonly chain: string
  readonly amount: string
}

/** A quote applies only to the chain and amount that were requested. */
export async function previewGasFunding(
  request: GasStationQuoteRequest,
  current: () => GasStationQuoteRequest | null,
  api: Pick<GasStationApi, 'quote'>,
  signal?: AbortSignal
): Promise<GasQuote> {
  const quote = await api.quote(
    request.chain,
    request.chain === 'near' ? request.amount : inflateGasStationGasAmount(request.amount),
    signal
  )
  const latest = current()
  if (signal?.aborted || latest?.chain !== request.chain || latest.amount !== request.amount) {
    throw new GasStationError('gasStation.quoteRefresh')
  }
  return quote
}
