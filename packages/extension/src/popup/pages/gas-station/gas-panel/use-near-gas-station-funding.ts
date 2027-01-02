import { useEffect, useState } from 'react'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import {
  readNearGasStationFunding,
  type NearGasStationFundingAction,
  type NearGasStationFundingQuote
} from '@/services/gas-station/near-funding-client'

const RETRY_DELAYS_MS = [1_000, 2_000]

export function useNearGasStationFunding(
  action: NearGasStationFundingAction | null,
  enabled: boolean
): {
  readonly amountRaw: string | null
  readonly gasAmountRaw: string | null
  readonly sourceAddress: string | null
  /** Null until this action's sender has been read. */
  readonly accountActive: boolean | null
  readonly loading: boolean
} {
  const [settled, setSettled] = useState<{
    readonly actionKey: string
    readonly quote: NearGasStationFundingQuote | null
  } | null>(null)
  const actionKey = action ? JSON.stringify(action) : ''

  useEffect(() => {
    if (!enabled || !action) {
      setSettled(null)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    void (async () => {
      let quote: NearGasStationFundingQuote | null = null
      for (let attempt = 0; !signal.aborted; attempt += 1) {
        quote = await readNearGasStationFunding(action).catch(() => null)
        if (quote || attempt >= RETRY_DELAYS_MS.length) break
        await waitForDelayOrAbort(RETRY_DELAYS_MS[attempt], signal)
      }
      if (!signal.aborted) setSettled({ actionKey, quote })
    })()
    return () => controller.abort()
  }, [actionKey, enabled])

  const current = settled?.actionKey === actionKey ? settled : null
  return {
    amountRaw: settled?.quote?.amountRaw ?? null,
    gasAmountRaw: settled?.quote?.gasAmountRaw ?? null,
    sourceAddress: settled?.quote?.sourceAddress ?? null,
    accountActive: current?.quote?.accountActive ?? null,
    loading: enabled && actionKey !== '' && current === null
  }
}
