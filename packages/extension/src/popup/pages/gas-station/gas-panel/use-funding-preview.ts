import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { localizeGasStationMessage } from '../localize'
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
  const { t } = useTranslation()
  const request = quoteRequest(operation)
  const current = useRef(request)
  current.current = request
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
    setState({ key, quote: null, error: null, loading: true })
    void previewGasFunding(requested, () => current.current, gasStationApi, controller.signal).then(
      quote => {
        if (controller.signal.aborted) return
        setState({ key, quote, error: null, loading: false })
      },
      cause => {
        if (!controller.signal.aborted)
          setState({
            key,
            quote: null,
            error: localizeGasStationMessage(
              cause instanceof Error ? cause.message : t('gasStation.quoteUnavailableStation'),
              t
            ),
            loading: false
          })
      }
    )
    return () => controller.abort()
  }, [key])
  if (request === null) return { key, quote: null, error: null, loading: false }
  if (state.key === key) return state
  return { key, quote: null, error: null, loading: true }
}
