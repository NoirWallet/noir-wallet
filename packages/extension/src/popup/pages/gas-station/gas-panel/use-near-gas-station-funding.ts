import { useEffect, useState } from 'react'
import {
  readNearGasStationFunding,
  type NearGasStationFundingAction
} from '@/services/gas-station/near-funding-client'

export function useNearGasStationFunding(
  action: NearGasStationFundingAction | null,
  enabled: boolean
): {
  readonly amountRaw: string | null
  readonly sourceAddress: string | null
  readonly loading: boolean
} {
  const [amountRaw, setAmountRaw] = useState<string | null>(null)
  const [sourceAddress, setSourceAddress] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const actionKey = action ? JSON.stringify(action) : ''

  useEffect(() => {
    if (!enabled || !action) {
      setAmountRaw(null)
      setSourceAddress(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void readNearGasStationFunding(action)
      .then(result => {
        if (cancelled) return
        setAmountRaw(result.amountRaw)
        setSourceAddress(result.sourceAddress)
      })
      .catch(() => {
        if (cancelled) return
        setAmountRaw(null)
        setSourceAddress(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [actionKey, enabled])

  return { amountRaw, sourceAddress, loading }
}
