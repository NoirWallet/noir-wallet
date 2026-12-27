import { useCallback, useEffect, useRef, useState } from 'react'
import type { GasStationApi } from '@/services/gas-station/api/endpoints'
import { GAS_REQUEST_TERMINAL, gasRequestPollDelay } from '@/services/gas-station/request-gas'

type Submission = Awaited<ReturnType<GasStationApi['createGasRequest']>>
type GasRequest = Awaited<ReturnType<GasStationApi['gasRequest']>>
type RequestBody = Parameters<GasStationApi['createGasRequest']>[0]

export function useGasRequest(api: GasStationApi | null) {
  const [request, setRequest] = useState<GasRequest | null>(null)
  const [submission, setSubmission] = useState<Submission | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(false)
  const [quote, setQuote] = useState<Awaited<ReturnType<GasStationApi['quote']>> | null>(null)
  const [startedAt, setStartedAt] = useState(0)
  const pendingKey = useRef<string | null>(null)
  const pendingPayload = useRef<string | null>(null)
  const inFlight = useRef(false)
  const [pollAttempt, setPollAttempt] = useState(0)

  const preview = useCallback(
    async (chain: string, amount: string) => {
      if (!api) throw new Error('Gas Station authentication is unavailable')
      const result = await api.quote(chain, amount)
      setQuote(result)
      return result
    },
    [api]
  )
  const submit = useCallback(
    async (input: Omit<RequestBody, 'idempotency_key'>) => {
      if (!api) throw new Error('Gas Station authentication is unavailable')
      const payload = JSON.stringify(input)
      if (inFlight.current) throw new Error('Gas Station request is already in progress')
      if (pendingPayload.current !== null && pendingPayload.current !== payload) {
        throw new Error('A new Gas Station submission requires a new attempt')
      }
      inFlight.current = true
      pendingPayload.current = payload
      const key = pendingKey.current ?? crypto.randomUUID()
      pendingKey.current = key
      setLoading(true)
      setError(null)
      try {
        const created = await api.createGasRequest({ ...input, idempotency_key: key })
        pendingKey.current = null
        pendingPayload.current = null
        setRequest(null)
        setSubmission(created)
        setStartedAt(Date.now())
        return created
      } catch (cause) {
        setError(cause)
        throw cause
      } finally {
        inFlight.current = false
        setLoading(false)
      }
    },
    [api]
  )
  const newAttempt = useCallback(() => {
    if (inFlight.current) throw new Error('Gas Station request is already in progress')
    pendingKey.current = null
    pendingPayload.current = null
  }, [])
  useEffect(() => {
    if (!api || !submission || (request && GAS_REQUEST_TERMINAL.has(request.status))) return
    let cancelled = false
    const controller = new AbortController()
    const delay = gasRequestPollDelay(startedAt)
    const timer = setTimeout(() => {
      void api
        .gasRequest(submission.id, controller.signal)
        .then(next => {
          if (!cancelled) setRequest(next)
        })
        .catch(cause => {
          if (!cancelled && !controller.signal.aborted) {
            setError(cause)
            setPollAttempt(attempt => attempt + 1)
          }
        })
    }, delay)
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, submission, request, startedAt, pollAttempt])
  return { request, submission, quote, error, loading, preview, submit, newAttempt }
}
