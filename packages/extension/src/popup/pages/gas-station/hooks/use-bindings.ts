import { useCallback, useState } from 'react'
import type { GasStationApi } from '@/services/gas-station/api/endpoints'

type BindingResult = Awaited<ReturnType<GasStationApi['bindings']>>
type BindBody = Parameters<GasStationApi['bind']>[0]

export function useBindings(api: GasStationApi | null) {
  const [result, setResult] = useState<BindingResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const check = useCallback(
    async (addresses: string[], signal?: AbortSignal) => {
      if (!api) throw new Error('Gas Station authentication is unavailable')
      setLoading(true)
      try {
        const next = await api.bindings(addresses, signal)
        if (!signal?.aborted) {
          setResult(next)
          setError(null)
        }
        return next
      } catch (cause) {
        if (!signal?.aborted) setError(cause)
        throw cause
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [api]
  )
  const bind = useCallback(
    async (signed: BindBody) => {
      if (!api) throw new Error('Gas Station authentication is unavailable')
      // A trusted Background signer must construct the batch and its base signature.
      return api.bind(signed)
    },
    [api]
  )
  return { result, loading, error, check, bind }
}
