import { useEffect, useRef, type RefObject } from 'react'
import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/core/services/rhea-swap'
import { isRheaSwapQuoteFresh } from '@/core/services/rhea-swap/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { isCurrentRheaSwapQuote } from '@/popup/services/quote-review'
import {
  getRheaSwapQuoteFailure,
  retrySwapRead,
  rheaSwapClient
} from '@/popup/services/rhea-swap-client'
import {
  isSwapQuoteRefreshReady,
  type buildLiveSwapQuoteRequest,
  type SwapQuoteRefreshTarget
} from '@/popup/services/swap-page-model'

const QUOTE_DEBOUNCE_MS = 800

interface RheaSwapQuoteOptions {
  viewStep: 'input' | 'review' | 'approval-pending'
  recoveringApproval: boolean
  scopeKey: string
  request: ReturnType<typeof buildLiveSwapQuoteRequest>
  purpose: Parameters<typeof rheaSwapClient.quote>[1]
  fundingSource: Parameters<typeof rheaSwapClient.quote>[2]
  refreshTick: number
  currentQuote: RheaSwapQuoteView | null
  currentKey: string | null
  outputDecimals: number | undefined
  immediate: boolean
  sequence: RefObject<number>
  lastRequestedKey: RefObject<string | null>
  reviewRefreshTarget: RefObject<SwapQuoteRefreshTarget | null>
  autoReviewStartedScope: RefObject<string | null>
  setQuote: (quote: RheaSwapQuoteView | null) => void
  setReview: (review: RheaSwapReviewView | null) => void
  setQuoteKey: (key: string | null) => void
  setAmountOut: (amount: string) => void
  setDepositAddress: (address: string) => void
  setQuoteError: (message: string | null) => void
  setQuoteRetryable: (retryable: boolean) => void
  setIsQuoting: (quoting: boolean) => void
  setTransferPreparationError: (message: string | null) => void
}

export function useRheaSwapQuote({
  viewStep,
  recoveringApproval,
  scopeKey,
  request,
  purpose,
  fundingSource,
  refreshTick,
  currentQuote,
  currentKey,
  outputDecimals,
  immediate,
  sequence,
  lastRequestedKey,
  reviewRefreshTarget,
  autoReviewStartedScope,
  setQuote,
  setReview,
  setQuoteKey,
  setAmountOut,
  setDepositAddress,
  setQuoteError,
  setQuoteRetryable,
  setIsQuoting,
  setTransferPreparationError
}: RheaSwapQuoteOptions): void {
  const effectKey = JSON.stringify([scopeKey, purpose, request?.key ?? null])
  const lastRefreshTick = useRef(refreshTick)
  // Receiving a quote updates display state; only a new intent or refresh starts a request.
  const snapshot = useRef({ request, currentQuote, currentKey, immediate })
  snapshot.current = { request, currentQuote, currentKey, immediate }
  // Callers may pass inline setters; quote requests must follow intent, not callback identity.
  const setters = useRef({
    setQuote,
    setReview,
    setQuoteKey,
    setAmountOut,
    setDepositAddress,
    setQuoteError,
    setQuoteRetryable,
    setIsQuoting,
    setTransferPreparationError
  })
  setters.current = {
    setQuote,
    setReview,
    setQuoteKey,
    setAmountOut,
    setDepositAddress,
    setQuoteError,
    setQuoteRetryable,
    setIsQuoting,
    setTransferPreparationError
  }

  useEffect(() => {
    const { setQuote, setReview, setQuoteError, setQuoteRetryable, setIsQuoting } = setters.current
    const refreshingReview = viewStep === 'review' && reviewRefreshTarget.current !== null
    if (recoveringApproval || (viewStep !== 'input' && !refreshingReview)) {
      setIsQuoting(false)
      return
    }

    const requestSequence = ++sequence.current
    const { request, currentQuote, currentKey, immediate } = snapshot.current
    const requestChanged = lastRequestedKey.current !== effectKey
    const refreshRequested = lastRefreshTick.current !== refreshTick
    lastRequestedKey.current = effectKey
    lastRefreshTick.current = refreshTick

    const clearOutput = () => {
      setters.current.setQuoteKey(null)
      setters.current.setAmountOut('')
      setters.current.setDepositAddress('')
    }

    if (requestChanged) {
      const target = reviewRefreshTarget.current
      if (target && request && !isSwapQuoteRefreshReady(target, request, request.key)) {
        reviewRefreshTarget.current = null
        autoReviewStartedScope.current = null
      }
      if (!refreshingReview) {
        setQuote(null)
        setReview(null)
      }
      clearOutput()
    }
    setQuoteError(null)
    setQuoteRetryable(false)

    if (
      !request ||
      outputDecimals === undefined ||
      (!requestChanged &&
        !refreshRequested &&
        !refreshingReview &&
        isCurrentRheaSwapQuote(currentQuote, currentKey, request.key))
    ) {
      setIsQuoting(false)
      return
    }

    setIsQuoting(true)
    let disposed = false
    const isCurrent = () => !disposed && requestSequence === sequence.current
    const requestQuote = async () => {
      try {
        const quote = await retrySwapRead(
          () => rheaSwapClient.quote(request.request, purpose, fundingSource),
          isCurrent
        )
        if (!isCurrent()) {
          void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
          return
        }
        setters.current.setQuote(quote)
        setters.current.setQuoteKey(request.key)
        setters.current.setAmountOut(
          formatBaseUnitDecimalAmount(quote.estimatedOut, outputDecimals)
        )
        setters.current.setDepositAddress('')
      } catch (error) {
        if (!isCurrent()) return
        const failure = getRheaSwapQuoteFailure(error)
        reviewRefreshTarget.current = null
        if (refreshingReview) {
          setters.current.setTransferPreparationError(failure.message)
        } else {
          setters.current.setQuote(null)
        }
        clearOutput()
        setters.current.setQuoteError(failure.message)
        setters.current.setQuoteRetryable(failure.retryable)
      } finally {
        if (isCurrent()) setters.current.setIsQuoting(false)
      }
    }
    const timer = window.setTimeout(() => void requestQuote(), immediate ? 0 : QUOTE_DEBOUNCE_MS)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [
    viewStep,
    recoveringApproval,
    refreshTick,
    effectKey,
    purpose,
    fundingSource,
    outputDecimals,
    sequence,
    lastRequestedKey,
    reviewRefreshTarget,
    autoReviewStartedScope
  ])
}

export function useResumeRheaSwapReview({
  target,
  request,
  quoteKey,
  quote,
  isQuoting,
  onReview
}: {
  target: RefObject<SwapQuoteRefreshTarget | null>
  request: ReturnType<typeof buildLiveSwapQuoteRequest>
  quoteKey: string | null
  quote: RheaSwapQuoteView | null
  isQuoting: boolean
  onReview: () => Promise<void>
}): void {
  useEffect(() => {
    if (
      isQuoting ||
      !quote ||
      !isSwapQuoteRefreshReady(target.current, request, quoteKey) ||
      !isRheaSwapQuoteFresh(quote)
    ) {
      return
    }
    target.current = null
    void onReview()
  }, [target, request, quoteKey, quote, isQuoting, onReview])
}
