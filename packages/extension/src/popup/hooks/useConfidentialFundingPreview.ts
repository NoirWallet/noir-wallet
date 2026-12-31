import { useEffect, useRef, useState } from 'react'
import type { ConfidentialFundingPreview } from '@/services/shield'
import {
  confidentialFundingClient,
  type PrepareConfidentialFundingRequest
} from '@/services/shield/funding/client'
import { useTranslation } from '@/i18n'
import { CONFIDENTIAL_SESSION_REQUIRED_ERROR } from '@/services/shield'
import {
  getSwapQuoteIssue,
  swapQuoteIssue,
  type SwapQuoteIssue
} from '@/services/swap/swap-quote-error-message'

const PREVIEW_DEBOUNCE_MS = 350
const PREVIEW_EXPIRY_BUFFER_MS = 5_000

type PreviewState = Readonly<{
  key: string | null
  value: ConfidentialFundingPreview | null
  error: SwapQuoteIssue | { reason: 'authorization'; message: string } | null
  loading: boolean
}>

export function useConfidentialFundingPreview(
  request: PrepareConfidentialFundingRequest | null,
  scopeKey: string
) {
  const { t } = useTranslation()
  const [state, setState] = useState<PreviewState>({
    key: null,
    value: null,
    error: null,
    loading: false
  })
  const [revision, setRevision] = useState(0)
  const inFlight = useRef(new Map<string, Promise<ConfidentialFundingPreview>>())
  const requestRef = useRef(request)
  requestRef.current = request
  const key = request ? `${scopeKey}:${JSON.stringify(request)}` : null

  useEffect(() => {
    const currentRequest = requestRef.current
    if (!currentRequest || !key) {
      setState({ key: null, value: null, error: null, loading: false })
      return
    }
    let active = true
    let expiryTimer: number | undefined
    setState({ key, value: null, error: null, loading: true })
    const debounceTimer = window.setTimeout(() => {
      let pending = inFlight.current.get(key)
      if (!pending) {
        pending = confidentialFundingClient.preview(currentRequest)
        inFlight.current.set(key, pending)
        void pending
          .finally(() => {
            if (inFlight.current.get(key) === pending) inFlight.current.delete(key)
          })
          .catch(() => {})
      }
      void pending
        .then(value => {
          if (!active) return
          const remaining = value.expiresAt - Date.now() - PREVIEW_EXPIRY_BUFFER_MS
          const expire = () => {
            if (active)
              setState({
                key,
                value: null,
                error: swapQuoteIssue('expired', t),
                loading: false
              })
          }
          if (remaining <= 0) return expire()
          setState({ key, value, error: null, loading: false })
          expiryTimer = window.setTimeout(expire, remaining)
        })
        .catch(error => {
          if (active)
            setState({
              key,
              value: null,
              error:
                (error instanceof Error ? error.message : error) ===
                CONFIDENTIAL_SESSION_REQUIRED_ERROR
                  ? { reason: 'authorization', message: t('send.updateShield') }
                  : getSwapQuoteIssue(error, t),
              loading: false
            })
        })
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      active = false
      window.clearTimeout(debounceTimer)
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer)
    }
  }, [key, revision, t])

  return {
    preview:
      state.key === key &&
      state.value &&
      state.value.expiresAt > Date.now() + PREVIEW_EXPIRY_BUFFER_MS
        ? state.value
        : null,
    loading: Boolean(key) && (state.key !== key || state.loading),
    error: state.key === key ? (state.error?.message ?? null) : null,
    reason: state.key === key ? state.error?.reason : undefined,
    retry: () => setRevision(value => value + 1)
  }
}
