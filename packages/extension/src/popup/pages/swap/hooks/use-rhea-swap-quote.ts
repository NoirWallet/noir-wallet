import { useEffect, useRef } from 'react'
import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/services/swap/rhea-swap'
import { isRheaSwapQuoteFresh } from '@/services/swap/rhea-swap/quote-validity'
import { logger } from '@/lib/logger'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { rheaSwapClient } from '@/popup/services/rhea-swap-client'
import { getRheaSwapQuoteFailure } from '@/services/swap/rhea-swap/pop-client/errors'
import { isSwapQuoteRefreshReady } from '@/popup/services/swap-page-model'
import {
  readSwapPageRefs,
  readSwapPageState,
  setSwapPageState
} from '@/popup/pages/swap/swap-page-store'
import { quoteBestSwap } from '@/popup/services/best-swap-quote-client'
import {
  cancelNativeZecIntentsSwap,
  type PrepareNativeZecIntentsSwapInput
} from '@/popup/services/native-zec-intents-swap-client'

const QUOTE_DEBOUNCE_MS = 800
const NATIVE_QUOTE_EXPIRY_BUFFER_MS = 5_000

interface RheaSwapQuoteOptions {
  /** Direct Intents request compared with RHEA for public native ZEC swaps. */
  oneClick: PrepareNativeZecIntentsSwapInput | null
  purpose: Parameters<typeof rheaSwapClient.quote>[1]
  setQuote: (quote: RheaSwapQuoteView | null) => void
  setReview: (review: RheaSwapReviewView | null) => void
  setQuoteKey: (key: string | null) => void
  setQuoteReceivedAt: (time: number | null) => void
  setAmountOut: (amount: string) => void
  setDepositAddress: (address: string) => void
  setQuoteError: (message: string | null) => void
  setQuoteRetryable: (retryable: boolean) => void
  setIsQuoting: (quoting: boolean) => void
  setTransferPreparationError: (message: string | null) => void
}

export function cancelPublicNativeQuote(): void {
  const page = readSwapPageState()
  const quoteId = page.nativeIntentsQuote?.review.quoteId
  if (page.swapQuoteProvider !== 'one-click' || !quoteId) return
  setSwapPageState({ swapQuoteProvider: null, nativeIntentsQuote: null })
  if (readSwapPageRefs().nativeIntentsSubmittingQuoteId.current !== quoteId) {
    void cancelNativeZecIntentsSwap(quoteId).catch(() => {})
  }
}

export function useRheaSwapQuote({
  oneClick,
  purpose,
  setQuote,
  setReview,
  setQuoteKey,
  setQuoteReceivedAt,
  setAmountOut,
  setDepositAddress,
  setQuoteError,
  setQuoteRetryable,
  setIsQuoting,
  setTransferPreparationError
}: RheaSwapQuoteOptions): void {
  const page = readSwapPageState()
  const viewStep = page.viewStep
  const request = page.liveQuoteRequest
  const refreshTick = page.quoteRefreshTick
  const currentQuote = page.quoteResult
  const currentKey = page.liveQuoteKey
  const walletId = page.effectiveWalletId
  const accountId = page.effectiveAccountId
  const swap = page.swap
  const scopeKey = JSON.stringify([page.walletSourcesScope, page.currentNetwork])
  const outputDecimals = page.swap?.tokenOut?.decimals
  const immediate = Boolean(page.maxSelected || (page.isPrivateFunding && page.autoReviewRequested))
  const fundingSource =
    (purpose === 'wallet-swap' || purpose === 'private-swap') && swap?.isZecSource
      ? page.fundingSource
      : undefined
  const {
    autoReviewStartedScope,
    lastRequestedQuoteKey: lastRequestedKey,
    quoteRequestSequence: sequence,
    reviewAfterQuoteRefresh: reviewRefreshTarget
  } = readSwapPageRefs()
  const effectKey = JSON.stringify([
    scopeKey,
    purpose,
    request?.key ?? null,
    oneClick ? JSON.stringify(oneClick.destination) : null
  ])
  const lastRefreshTick = useRef(refreshTick)
  // Receiving a quote updates display state; only a new intent or refresh starts a request.
  const snapshot = useRef({
    request,
    currentQuote,
    currentKey,
    immediate,
    walletId,
    accountId,
    oneClick
  })
  snapshot.current = { request, currentQuote, currentKey, immediate, walletId, accountId, oneClick }

  useEffect(() => cancelPublicNativeQuote, [])

  useEffect(() => {
    const refreshingReview = viewStep === 'review' && reviewRefreshTarget.current !== null
    if (viewStep !== 'input' && !refreshingReview) {
      setIsQuoting(false)
      return
    }

    const { request, currentQuote, currentKey, immediate, walletId, accountId, oneClick } =
      snapshot.current
    const requestChanged = lastRequestedKey.current !== effectKey
    const refreshRequested = lastRefreshTick.current !== refreshTick
    lastRequestedKey.current = effectKey
    lastRefreshTick.current = refreshTick

    const clearOutput = () => {
      setQuoteKey(null)
      setQuoteReceivedAt(null)
      setAmountOut('')
      setDepositAddress('')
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
      cancelPublicNativeQuote()
      clearOutput()
    }
    setQuoteError(null)
    setQuoteRetryable(false)

    const latest = readSwapPageState()
    const nativeQuote = latest.swapQuoteProvider === 'one-click' ? latest.nativeIntentsQuote : null
    const unchangedFreshQuote =
      !requestChanged &&
      !refreshRequested &&
      !refreshingReview &&
      request &&
      currentKey === request.key &&
      ((currentQuote && isRheaSwapQuoteFresh(currentQuote)) ||
        (nativeQuote?.key === request.key &&
          nativeQuote.review.expiresAt > Date.now() + NATIVE_QUOTE_EXPIRY_BUFFER_MS))
    if (!request || outputDecimals === undefined || unchangedFreshQuote) {
      // Review preparation shares this counter. Bumping it while the displayed
      // quote is unchanged cancels the Swap click before the review opens.
      if (requestChanged || refreshRequested || refreshingReview) sequence.current += 1
      setIsQuoting(false)
      return
    }

    const requestSequence = ++sequence.current
    setIsQuoting(true)
    let disposed = false
    const isCurrent = () => !disposed && requestSequence === sequence.current
    const requestQuote = async () => {
      try {
        const best =
          purpose === 'wallet-swap' && request.request.confidentiality === undefined
            ? await quoteBestSwap({
                request: request.request,
                ...(fundingSource ? { zcashFundingSource: fundingSource } : {}),
                ...(oneClick ? { oneClick } : {})
              })
            : {
                provider: 'rhea' as const,
                quote: await rheaSwapClient.quote(request.request, purpose, fundingSource)
              }
        if (!isCurrent()) {
          void (
            best.provider === 'rhea'
              ? rheaSwapClient.discard(best.quote.quoteHandle)
              : cancelNativeZecIntentsSwap(best.review.quoteId)
          ).catch(() => {})
          return
        }
        cancelPublicNativeQuote()
        setQuoteKey(request.key)
        if (best.provider === 'rhea') {
          setSwapPageState({ swapQuoteProvider: 'rhea' })
          setQuote(best.quote)
          setQuoteReceivedAt(best.quote.receivedAt)
          setAmountOut(formatBaseUnitDecimalAmount(best.quote.estimatedOut, outputDecimals))
          setDepositAddress('')
        } else {
          setQuote(null)
          setSwapPageState({
            swapQuoteProvider: 'one-click',
            nativeIntentsQuote: { key: request.key, review: best.review }
          })
          setQuoteReceivedAt(Date.now())
          setAmountOut(formatBaseUnitDecimalAmount(best.review.expectedOutputRaw, outputDecimals))
          setDepositAddress(best.review.depositAddress)
        }
      } catch (error) {
        if (!isCurrent()) return
        const failure = getRheaSwapQuoteFailure(error)
        logger.warn('[Swap] Quote failed', walletId ?? undefined, accountId ?? undefined, error)
        reviewRefreshTarget.current = null
        if (refreshingReview) {
          setTransferPreparationError(failure.message)
        } else {
          setQuote(null)
          cancelPublicNativeQuote()
        }
        clearOutput()
        setQuoteError(failure.message)
        setQuoteRetryable(failure.retryable)
      } finally {
        if (isCurrent()) setIsQuoting(false)
      }
    }
    const timer = window.setTimeout(() => void requestQuote(), immediate ? 0 : QUOTE_DEBOUNCE_MS)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [
    viewStep,
    refreshTick,
    effectKey,
    purpose,
    fundingSource,
    outputDecimals,
    setQuote,
    setReview,
    setQuoteKey,
    setQuoteReceivedAt,
    setAmountOut,
    setDepositAddress,
    setQuoteError,
    setQuoteRetryable,
    setIsQuoting,
    setTransferPreparationError
  ])
}

export function useResumeRheaSwapReview(): void {
  const page = readSwapPageState()
  const request = page.liveQuoteRequest
  const quoteKey = page.liveQuoteKey
  const quote = page.quoteResult
  const isQuoting = Boolean(page.swap?.isQuoting)
  const onReview = page.reviewLiveQuote
  const { reviewAfterQuoteRefresh: target } = readSwapPageRefs()
  useEffect(() => {
    if (
      !onReview ||
      !isSwapQuoteRefreshReady(target.current, request, quoteKey) ||
      isQuoting ||
      !quote ||
      !request ||
      quoteKey !== request.key ||
      !isRheaSwapQuoteFresh(quote)
    ) {
      return
    }
    target.current = null
    void onReview()
  }, [request, quoteKey, quote, isQuoting, onReview])
}
