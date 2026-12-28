import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { useSwapState } from './useSwapState'
import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/services/swap/rhea'
import {
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/core/transactions/rhea-swap-quote-validity'
import { requiresOmniAccount } from '@/services/clients/crosschain-dex/protocol'
import { SWAP_PROVIDER_UNAVAILABLE } from '@/services/swap/swap-quote-error-message'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { isCurrentRheaSwapQuote } from '@/services/swap/quote-review'
import {
  getRheaSwapQuoteFailure,
  resolveSwapProviderQuote,
  retrySwapRead,
  rheaSwapClient
} from '@/services/swap/rhea/rhea-swap-client'
import {
  isSwapQuoteRefreshReady,
  type buildLiveSwapQuoteRequest,
  type SwapQuoteRefreshTarget
} from '@/services/swap/swap-page-model'

const QUOTE_DEBOUNCE_MS = 800
const QUOTE_REFRESH_MS = 10_000

export interface SwapQuoteReplacement {
  quote: RheaSwapQuoteView
  finish: (ready: boolean) => boolean
}

interface RheaSwapQuoteOptions {
  viewStep: 'input' | 'review' | 'approval-pending'
  recoveringApproval: boolean
  autoRefresh: boolean
  paused: boolean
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
  autoRefresh,
  paused,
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
}: RheaSwapQuoteOptions) {
  const [routesOpen, setRoutesOpen] = useState(false)
  const [replacement, setReplacement] = useState<SwapQuoteReplacement | null>(null)
  const selectedProvider = useRef<string | null>(null)
  const effectKey = JSON.stringify([scopeKey, purpose, request?.key ?? null])
  const lastRefreshTick = useRef(refreshTick)
  const scheduledQuote =
    autoRefresh && !paused && !routesOpen && viewStep === 'input' && currentKey === request?.key
      ? currentQuote
      : null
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

    const { request, currentQuote, currentKey, immediate } = snapshot.current
    const requestChanged = lastRequestedKey.current !== effectKey
    const reuse = !requestChanged && lastRefreshTick.current === refreshTick && !refreshingReview
    lastRefreshTick.current = refreshTick
    if (reuse && autoRefresh && (!scheduledQuote || reviewRefreshTarget.current)) return
    const previous = reuse ? scheduledQuote : null
    const requestSequence = ++sequence.current

    const emptyOutput = { quoteKey: null, amountOut: '', depositAddress: '' }

    if (requestChanged) {
      lastRequestedKey.current = null
      selectedProvider.current = null
      setRoutesOpen(false)
      const target = reviewRefreshTarget.current
      if (target && request && !isSwapQuoteRefreshReady(target, request, request.key)) {
        reviewRefreshTarget.current = null
        autoReviewStartedScope.current = null
      }
      update(refreshingReview ? emptyOutput : { ...emptyOutput, quote: null, review: null })
    }
    if (!previous) {
      update({ quoteError: null })
      retryable.current(false)
    }

    if (
      !request ||
      outputDecimals === undefined ||
      (reuse && !previous && isCurrentRheaSwapQuote(currentQuote, currentKey, request.key))
    ) {
      update({ quoting: false })
      return
    }

    if (!previous) update({ quoting: true })
    let disposed = false
    let timer: number | undefined
    let pending: RheaSwapQuoteView | null = null
    const isCurrent = () => !disposed && requestSequence === sequence.current
    const discard = (quote: RheaSwapQuoteView) =>
      void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
    const schedule = (from: number) => {
      const next = previous
        ? Math.min(from + QUOTE_REFRESH_MS, getRheaSwapQuoteDeadline(previous))
        : from + (immediate ? 0 : QUOTE_DEBOUNCE_MS)
      timer = window.setTimeout(requestQuote, Math.max(0, next - Date.now()))
    }
    const fail = (error: unknown) => {
      if (!isCurrent()) return
      if (previous && error !== SWAP_PROVIDER_UNAVAILABLE && isRheaSwapQuoteFresh(previous)) {
        return schedule(Date.now())
      }
      if (previous) discard(previous)
      const failure = getRheaSwapQuoteFailure(
        previous && error !== SWAP_PROVIDER_UNAVAILABLE ? 'Quote expired.' : error
      )
      reviewRefreshTarget.current = null
      update({
        ...emptyOutput,
        quoteError: failure.message,
        ...(refreshingReview ? { preparationError: failure.message } : { quote: null })
      })
      retryable.current(failure.retryable)
    }
    const requestQuote = async () => {
      if (!isCurrent()) return
      if (previous && document.hidden) {
        document.addEventListener('visibilitychange', requestQuote, { once: true })
        return
      }
      lastRequestedKey.current = effectKey
      try {
        const read = () => rheaSwapClient.quote(request.request, purpose, fundingSource)
        let quote = await (previous ? read() : retrySwapRead(read, isCurrent))
        if (isCurrent() && selectedProvider.current) {
          const selected = await resolveSwapProviderQuote(quote, selectedProvider.current)
          if (!selected) return fail(SWAP_PROVIDER_UNAVAILABLE)
          quote = selected
        }
        if (!isCurrent()) return discard(quote)
        const amount = formatBaseUnitDecimalAmount(quote.estimatedOut, outputDecimals)
        if (
          previous &&
          !(purpose === 'wallet-swap' && requiresOmniAccount(quote.router, request.request))
        ) {
          pending = quote
          setReplacement({
            quote,
            finish(ready) {
              if (!isCurrent() || pending !== quote) return false
              pending = null
              setReplacement(null)
              if (!ready || !isRheaSwapQuoteFresh(quote)) {
                discard(quote)
                fail('Quote expired.')
                return false
              }
              update({ quote, amountOut: amount })
              discard(previous)
              return true
            }
          })
          return
        }
        update({ quote, quoteKey: request.key, amountOut: amount, depositAddress: '' })
        if (previous) discard(previous)
      } catch (error) {
        fail(error)
      } finally {
        if (!previous && isCurrent()) update({ quoting: false })
      }
    }
    schedule(previous?.receivedAt ?? Date.now())
    return () => {
      disposed = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', requestQuote)
      if (pending) {
        discard(pending)
        setReplacement(null)
      }
    }
  }, [
    viewStep,
    recoveringApproval,
    autoRefresh,
    scheduledQuote,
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

  return {
    replacement: scheduledQuote ? replacement : null,
    selectedProvider,
    routesOpen,
    setRoutesOpen
  }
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
