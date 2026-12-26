import { useEffect, useRef, useState, type RefObject } from 'react'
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
  setAmountOut,
  setDepositAddress,
  setQuoteError,
  setIsQuoting,
  setQuoteRetryable,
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
  readonly setAmountOut: (amount: string) => void
  readonly setDepositAddress: (address: string) => void
  readonly setQuoteError: (message: string | null) => void
  readonly setIsQuoting: (quoting: boolean) => void
  readonly setQuoteRetryable: (retryable: boolean) => void
  readonly isSending: boolean
  readonly onExpire: () => void
}) {
  const [nativeIntentsQuote, setNativeIntentsQuote] = useState<{
    readonly key: string
    readonly review: NativeZecIntentsSwapReview
  } | null>(null)
  const requestKey = request?.key ?? null
  const requestRef = useRef(request)
  const submittingQuoteId = useRef<string | null>(null)
  requestRef.current = request
  const setters = useRef({
    setAmountOut,
    setDepositAddress,
    setQuoteError,
    setIsQuoting,
    setQuoteRetryable
  })
  setters.current = {
    setAmountOut,
    setDepositAddress,
    setQuoteError,
    setIsQuoting,
    setQuoteRetryable
  }
  useEffect(() => {
    if (!active) {
      setNativeIntentsQuote(null)
      return
    }
    const sequence = ++quoteRequestSequence.current
    const request = requestRef.current
    setNativeIntentsQuote(null)
    setters.current.setAmountOut('')
    setters.current.setDepositAddress('')
    setters.current.setQuoteError(null)
    setters.current.setQuoteRetryable(false)
    if (!request) {
      setters.current.setIsQuoting(false)
      return
    }
    setters.current.setIsQuoting(true)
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
            setters.current.setQuoteError('Swap quote changed. Try again.')
            setters.current.setQuoteRetryable(true)
            return
          }
          setNativeIntentsQuote({ key: request.key, review })
          setters.current.setAmountOut(output.amountOut)
          setters.current.setDepositAddress(output.depositAddress)
        })
        .catch(error => {
          if (!isCurrent()) return
          const failure = getRheaSwapQuoteFailure(error)
          setters.current.setQuoteError(failure.message)
          setters.current.setQuoteRetryable(failure.retryable)
        })
        .finally(() => {
          if (isCurrent()) setters.current.setIsQuoting(false)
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
