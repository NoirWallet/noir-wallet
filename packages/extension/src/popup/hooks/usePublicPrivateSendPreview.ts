import { useCallback, useEffect, useRef, useState } from 'react'
import { getRheaSwapErrorMessage } from '@/services/swap/rhea/rhea-swap-client'
import { getRheaSwapQuoteDeadline } from '@/services/swap/swap-page-model'
import {
  discardPublicPrivateSendQuote,
  loadPublicPrivateSendPreview,
  type PublicPrivateSendPreviewInputs
} from '@/services/workflows/send-privately'

export type PublicPrivateSendPreview = NonNullable<
  Awaited<ReturnType<typeof loadPublicPrivateSendPreview>>
>

export function usePublicPrivateSendPreview(
  inputs: PublicPrivateSendPreviewInputs,
  previewKey: string | null
) {
  const [preview, setPreview] = useState<PublicPrivateSendPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const retry = useCallback(() => setRetryCount(count => count + 1), [])
  const reportUnavailable = useCallback(() => setError('Quote unavailable. Try again.'), [])
  const latestInputs = useRef(inputs)
  latestInputs.current = inputs
  const currentPreviewKey = useRef(previewKey)
  currentPreviewKey.current = previewKey
  useEffect(() => {
    setPreview(null)
    setLoading(Boolean(previewKey))
    setError(null)
    if (!previewKey) return

    let cancelled = false
    let heldQuoteHandle: string | null = null
    let expiryTimer: number | undefined
    const isCurrent = () => !cancelled && currentPreviewKey.current === previewKey
    const release = () => {
      if (heldQuoteHandle) discardPublicPrivateSendQuote(heldQuoteHandle)
      heldQuoteHandle = null
    }
    const timer = window.setTimeout(async () => {
      try {
        const preview = await loadPublicPrivateSendPreview(
          latestInputs.current,
          previewKey,
          isCurrent
        )
        if (!preview) return
        heldQuoteHandle = preview.quote.quoteHandle
        if (!isCurrent()) return release()
        setPreview(preview)
        setLoading(false)
        expiryTimer = window.setTimeout(
          () => {
            if (!isCurrent()) return
            setPreview(null)
            setError('Quote expired. Try again.')
            release()
          },
          Math.max(0, getRheaSwapQuoteDeadline(preview.quote) - Date.now())
        )
      } catch (cause) {
        if (!isCurrent()) return
        setPreview(null)
        setLoading(false)
        setError(getRheaSwapErrorMessage(cause))
      }
    }, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer)
      release()
    }
  }, [previewKey, retryCount])

  return { key: previewKey, preview, loading, error, retry, reportUnavailable }
}
