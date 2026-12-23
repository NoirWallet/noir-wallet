import { useEffect, useRef, useState } from 'react'
import { gasStationApi } from '../api/popup-client'
import type { GasQuote } from '../api/endpoints'
import { previewGasFunding, type GasStationQuoteRequest } from './funding'
import type { GasStationQuoteTarget } from './operation'

function quoteRequest(operation: GasStationQuoteTarget | null): GasStationQuoteRequest | null {
  if (
    !operation?.supported ||
    !operation.amount ||
    operation.amount === '0' ||
    operation.feeLoading
  ) {
    return null
  }
  return { chain: operation.chain, amount: operation.amount }
}

export function useGasFundingPreview(operation: GasStationQuoteTarget | null) {
  const request = quoteRequest(operation)
  const current = useRef(request)
  current.current = request
  const lastQuote = useRef<{ chain: string; quote: GasQuote } | null>(null)
  const [state, setState] = useState<{
    key: string
    quote: GasQuote | null
    error: string | null
    loading: boolean
  }>({
    key: '',
    quote: null,
    error: null,
    loading: false
  })
  const key = request ? `${request.chain}:${request.amount}` : ''
  useEffect(() => {
    const requested = current.current
    if (!requested) return
    const controller = new AbortController()
    setState(currentState => ({
      key,
      quote: currentState.quote ?? lastQuote.current?.quote ?? null,
      error: null,
      loading: true
    }))
    void previewGasFunding(requested, () => current.current, gasStationApi, controller.signal).then(
      quote => {
        if (controller.signal.aborted) return
        lastQuote.current = { chain: requested.chain, quote }
        setState({ key, quote, error: null, loading: false })
      },
      cause => {
        if (!controller.signal.aborted)
          setState({
            key,
            quote: lastQuote.current?.chain === requested.chain ? lastQuote.current.quote : null,
            error: cause instanceof Error ? cause.message : 'Gas Station quote unavailable',
            loading: false
          })
      }
    )
    return () => controller.abort()
  }, [key])
  const cachedQuote =
    lastQuote.current && operation?.chain === lastQuote.current.chain
      ? lastQuote.current.quote
      : null
  if (request === null) {
    // Keep the last same-chain quote while the next request is still forming.
    return cachedQuote
      ? { key, quote: cachedQuote, error: null, loading: Boolean(operation?.feeLoading) }
      : { key, quote: null, error: null, loading: false }
  }
  if (state.key === key) return state
  return { key, quote: state.quote ?? cachedQuote, error: null, loading: true }
}
