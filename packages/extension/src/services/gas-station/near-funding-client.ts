import { shareInFlight } from '@/lib/async-utils'
import type {
  NearGasStationFundingAction,
  NearGasStationFundingResult
} from '@/core/gas-station/funding-task'

export type { NearGasStationFundingAction }

export type { NearGasStationFundingResult as NearGasStationFundingQuote } from '@/core/gas-station/funding-task'

export async function readNearGasStationFunding(
  action: NearGasStationFundingAction
): Promise<NearGasStationFundingResult> {
  return shareInFlight(`near-gas-station-funding:${JSON.stringify(action)}`, async () => {
    const response: unknown = await chrome.runtime.sendMessage({
      type: 'READ_NEAR_GAS_STATION_FUNDING',
      action
    })
    if (
      !response ||
      typeof response !== 'object' ||
      !('result' in response) ||
      !response.result ||
      typeof response.result !== 'object'
    ) {
      const error =
        response &&
        typeof response === 'object' &&
        'error' in response &&
        typeof response.error === 'string'
          ? response.error
          : 'NEAR Gas Station funding is unavailable'
      throw new Error(error)
    }
    const result = response.result as Partial<NearGasStationFundingResult>
    if (
      typeof result.amountRaw !== 'string' ||
      typeof result.gasAmountRaw !== 'string' ||
      typeof result.sourceAddress !== 'string' ||
      typeof result.accountActive !== 'boolean'
    ) {
      throw new Error('NEAR Gas Station funding is unavailable')
    }
    return {
      amountRaw: result.amountRaw,
      gasAmountRaw: result.gasAmountRaw,
      sourceAddress: result.sourceAddress,
      accountActive: result.accountActive
    }
  })
}
