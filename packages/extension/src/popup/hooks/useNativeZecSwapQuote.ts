import { useEffect, useRef, useState, type RefObject } from 'react'
import type { QuoteOutput } from './useRheaSwapQuote'
import { useTranslation } from '@/i18n'
import {
  cancelNativeZecIntentsSwap,
  getNativeZecSwapQuoteRefreshAt,
  prepareNativeZecIntentsSwap,
  resolveNativeZecSwapQuoteOutput,
  type NativeZecIntentsSwapReview,
  type PrepareNativeZecIntentsSwapInput
} from '@/services/swap/intents/native-zec-intents-swap-client'
import { getRheaSwapQuoteFailure, retrySwapRead } from '@/services/swap/rhea/rhea-swap-client'

const QUOTE_DEBOUNCE_MS = 800

export function useNativeZecSwapQuote({
  active,
  request,
  outputDecimals,
  effectiveWalletId,
  effectiveAccountId,
  quoteRequestSequence,
  update,
  isSending,
  onExpire
}: {
  readonly active: boolean
  readonly request: {
    readonly key: string
    readonly input: PrepareNativeZecIntentsSwapInput
  } | null
  readonly outputDecimals: number | undefined
  readonly effectiveWalletId: string | null
  readonly effectiveAccountId: string | null
  readonly quoteRequestSequence: RefObject<number>
  readonly update: (changes: Partial<QuoteOutput & { quoteRetryable: boolean }>) => void
  readonly isSending: boolean
  readonly onExpire: () => void
}) {
  const { t } = useTranslation()
  const [nativeIntentsQuote, setNativeIntentsQuote] = useState<{
    readonly key: string
    readonly review: NativeZecIntentsSwapReview
  } | null>(null)
  const requestKey = request?.key ?? null
  const requestRef = useRef(request)
  const submittingQuoteId = useRef<string | null>(null)
  requestRef.current = request
  useEffect(() => {
    if (!active) {
      setNativeIntentsQuote(null)
      return
    }
    const sequence = ++quoteRequestSequence.current
    const request = requestRef.current
    setNativeIntentsQuote(null)
    update({
      amountOut: '',
      depositAddress: '',
      quoteError: null,
      quoteRetryable: false,
      quoting: Boolean(request)
    })
    if (!request) return
    let disposed = false
    let preparedQuoteId: string | null = null
    const isCurrent = () => !disposed && sequence === quoteRequestSequence.current
    const timer = window.setTimeout(() => {
      const input = { ...request.input, requestId: request.input.requestId ?? crypto.randomUUID() }
      void retrySwapRead(() => prepareNativeZecIntentsSwap(input), isCurrent)
        .then(review => {
          preparedQuoteId = review.quoteId
          if (!isCurrent()) {
            void cancelNativeZecIntentsSwap(review.quoteId).catch(() => {})
            return
          }
          const output = resolveNativeZecSwapQuoteOutput(review, request.input, outputDecimals)
          if (!output) {
            void cancelNativeZecIntentsSwap(review.quoteId).catch(() => {})
            update({ quoteError: t('swap.quoteChanged'), quoteRetryable: true })
            return
          }
          setNativeIntentsQuote({ key: request.key, review })
          update({ amountOut: output.amountOut, depositAddress: output.depositAddress })
        })
        .catch(error => {
          if (!isCurrent()) return
          const failure = getRheaSwapQuoteFailure(error, undefined, t)
          update({
            quoteError: failure.message,
            quoteReason: failure.reason,
            quoteRetryable: failure.retryable
          })
        })
        .finally(() => {
          if (isCurrent()) update({ quoting: false })
        })
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      if (preparedQuoteId && submittingQuoteId.current !== preparedQuoteId)
        void cancelNativeZecIntentsSwap(preparedQuoteId).catch(() => {})
    }
  }, [
    active,
    requestKey,
    outputDecimals,
    quoteRequestSequence,
    update,
    effectiveWalletId,
    effectiveAccountId
  ])
  const nativeIntentsQuoteReady = Boolean(
    requestKey &&
    nativeIntentsQuote?.key === requestKey &&
    getNativeZecSwapQuoteRefreshAt(nativeIntentsQuote.review) > Date.now()
  )
  useEffect(() => {
    if (!active || !nativeIntentsQuote || nativeIntentsQuote.key !== requestKey || isSending) return
    const remaining = getNativeZecSwapQuoteRefreshAt(nativeIntentsQuote.review) - Date.now()
    const timer = window.setTimeout(onExpire, Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [active, nativeIntentsQuote, requestKey, isSending, onExpire])

  return {
    quote: nativeIntentsQuote,
    ready: nativeIntentsQuoteReady,
    requestKey,
    requestRef,
    submittingQuoteId
  }
}
