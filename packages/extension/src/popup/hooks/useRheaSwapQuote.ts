import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { useSwapState } from './useSwapState'
import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/services/swap/rhea'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { isCurrentRheaSwapQuote } from '@/services/swap/quote-review'
import {
  getRheaSwapQuoteFailure,
  retrySwapRead,
  rheaSwapClient
} from '@/services/swap/rhea/rhea-swap-client'
import {
  isSwapQuoteRefreshReady,
  type buildLiveSwapQuoteRequest,
  type SwapQuoteRefreshTarget
} from '@/services/swap/swap-page-model'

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
  swap: QuoteForm
  patch: (changes: Partial<QuoteState>) => void
  setQuoteRetryable: (retryable: boolean) => void
}

type QuoteForm = Pick<
  ReturnType<typeof useSwapState>,
  'setAmountOut' | 'setDepositAddress' | 'setQuoteError' | 'setIsQuoting'
>

export interface QuoteOutput {
  amountOut: string
  depositAddress: string
  quoteError: string | null
  quoting: boolean
}

export interface QuoteState extends QuoteOutput {
  quote: RheaSwapQuoteView | null
  review: RheaSwapReviewView | null
  quoteKey: string | null
  preparationError: string | null
}

export function useQuoteOutput<State extends QuoteOutput>(
  swap: QuoteForm,
  patch: (changes: Partial<State>) => void
) {
  const setters = useRef({ swap, patch })
  setters.current = { swap, patch }
  return useCallback((changes: Partial<State>) => {
    const { swap, patch } = setters.current
    if (changes.amountOut !== undefined) swap.setAmountOut(changes.amountOut)
    if (changes.depositAddress !== undefined) swap.setDepositAddress(changes.depositAddress)
    if (changes.quoteError !== undefined) swap.setQuoteError(changes.quoteError)
    if (changes.quoting !== undefined) swap.setIsQuoting(changes.quoting)
    patch(changes)
  }, [])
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
  swap,
  patch,
  setQuoteRetryable
}: RheaSwapQuoteOptions): void {
  const effectKey = JSON.stringify([scopeKey, purpose, request?.key ?? null])
  const lastRefreshTick = useRef(refreshTick)
  // Receiving a quote updates display state; only a new intent or refresh starts a request.
  const snapshot = useRef({ request, currentQuote, currentKey, immediate })
  snapshot.current = { request, currentQuote, currentKey, immediate }
  // Callers may pass inline setters; quote requests must follow intent, not callback identity.
  const update = useQuoteOutput(swap, patch)
  const retryable = useRef(setQuoteRetryable)
  retryable.current = setQuoteRetryable

  useEffect(() => {
    const refreshingReview = viewStep === 'review' && reviewRefreshTarget.current !== null
    if (recoveringApproval || (viewStep !== 'input' && !refreshingReview)) {
      update({ quoting: false })
      return
    }

    const requestSequence = ++sequence.current
    const { request, currentQuote, currentKey, immediate } = snapshot.current
    const requestChanged = lastRequestedKey.current !== effectKey
    const refreshRequested = lastRefreshTick.current !== refreshTick
    lastRequestedKey.current = effectKey
    lastRefreshTick.current = refreshTick

    const emptyOutput = { quoteKey: null, amountOut: '', depositAddress: '' }

    if (requestChanged) {
      const target = reviewRefreshTarget.current
      if (target && request && !isSwapQuoteRefreshReady(target, request, request.key)) {
        reviewRefreshTarget.current = null
        autoReviewStartedScope.current = null
      }
      update(refreshingReview ? emptyOutput : { ...emptyOutput, quote: null, review: null })
    }
    update({ quoteError: null })
    retryable.current(false)

    if (
      !request ||
      outputDecimals === undefined ||
      (!requestChanged &&
        !refreshRequested &&
        !refreshingReview &&
        isCurrentRheaSwapQuote(currentQuote, currentKey, request.key))
    ) {
      update({ quoting: false })
      return
    }

    update({ quoting: true })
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
        update({
          quote,
          quoteKey: request.key,
          amountOut: formatBaseUnitDecimalAmount(quote.estimatedOut, outputDecimals),
          depositAddress: ''
        })
      } catch (error) {
        if (!isCurrent()) return
        const failure = getRheaSwapQuoteFailure(error)
        reviewRefreshTarget.current = null
        update({
          ...emptyOutput,
          quoteError: failure.message,
          ...(refreshingReview ? { preparationError: failure.message } : { quote: null })
        })
        retryable.current(failure.retryable)
      } finally {
        if (isCurrent()) update({ quoting: false })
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
