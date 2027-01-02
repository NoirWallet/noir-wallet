import { useCallback, useEffect, useRef, useState } from 'react'
import { swapQuoteIssue, type SwapQuoteIssue } from '@/services/swap/swap-quote-error-message'
import { getRheaSwapIssue } from '@/services/swap/rhea/rhea-swap-client'
import { useTranslation } from '@/i18n'
import { getRheaSwapQuoteDeadline } from '@/services/swap/swap-page-model'
import { useSwapPreferences } from '@/store/swap-store'
import {
  createPublicPrivateSendPreviewKey,
  discardPublicPrivateSendQuote,
  isPublicPrivateSendPreviewCurrent,
  loadPublicPrivateSendPreview,
  resolvePublicPrivateSendPreviewIdentity,
  type PublicPrivateSendPreview,
  type PublicPrivateSendPreviewInputs
} from '@/services/workflows/send-privately'

export function usePublicPrivateSendPreview({
  enabled,
  ...params
}: Omit<PublicPrivateSendPreviewInputs, 'slippage' | 'quoteMode'> & { readonly enabled: boolean }) {
  const slippage = useSwapPreferences(state => state.slippage)
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const inputs = { ...params, slippage, quoteMode }
  const previewKey = enabled
    ? createPublicPrivateSendPreviewKey(resolvePublicPrivateSendPreviewIdentity(inputs))
    : null
  const [preview, setPreview] = useState<PublicPrivateSendPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const { t } = useTranslation()
  const [issue, setIssue] = useState<SwapQuoteIssue | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const retry = useCallback(() => setRetryCount(count => count + 1), [])
  const latestInputs = useRef(inputs)
  latestInputs.current = inputs
  const currentPreviewKey = useRef(previewKey)
  currentPreviewKey.current = previewKey
  useEffect(() => {
    setPreview(null)
    setLoading(Boolean(previewKey))
    setIssue(null)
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
            setIssue(swapQuoteIssue('expired', t))
            release()
          },
          Math.max(0, getRheaSwapQuoteDeadline(preview.quote) - Date.now())
        )
      } catch (cause) {
        if (!isCurrent()) return
        setPreview(null)
        setLoading(false)
        setIssue(getRheaSwapIssue(cause, t))
      }
    }, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer)
      release()
    }
  }, [previewKey, retryCount, t])

  const isReady = () =>
    preview !== null &&
    preview.key === previewKey &&
    isPublicPrivateSendPreviewCurrent(preview, inputs)
  const confirmPreview = () => {
    if (previewKey === currentPreviewKey.current && isReady()) return true
    setIssue(swapQuoteIssue('unavailable', t))
    return false
  }
  return {
    key: previewKey,
    preview,
    loading,
    error: issue?.message ?? null,
    reason: issue?.reason,
    retry,
    ready: isReady(),
    confirmPreview
  }
}
