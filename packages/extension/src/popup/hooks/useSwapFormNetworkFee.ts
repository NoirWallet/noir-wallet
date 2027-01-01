import { useEffect, useRef, useState } from 'react'
import type { RheaSwapReviewView } from '@/services/swap/rhea'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import {
  isSwapQuotePriceMoved,
  type SwapQuoteReason
} from '@/services/swap/swap-quote-error-message'
import { useTranslation } from '@/i18n'
import { getSwapFormFailure, prepareSwapFormReview } from '@/services/swap/swap-network-fee'
import {
  discardSwapFee,
  matchesFeeSource,
  prepareSwapFee,
  swapFeeKey,
  waitingForSwapGasCatalog,
  type SwapFeeInput,
  type SwapFeeResult
} from '@/services/swap/swap-fee-workflow'

export interface SwapFormNetworkFeeState extends SwapFeeResult {
  readonly reason?: SwapQuoteReason
  readonly review: RheaSwapReviewView | null
  readonly loading: boolean
}

const idleState: SwapFormNetworkFeeState = {
  review: null,
  preview: null,
  loading: false,
  required: false,
  ready: true,
  error: null
}

const waitingState = { ...idleState, loading: true, ready: false, required: true }

export function useSwapFormNetworkFee(
  input: SwapFeeInput & {
    readonly setDepositAddress: (address: string) => void
    readonly onQuoteExpired?: (retry: boolean) => void
  }
): SwapFormNetworkFeeState {
  const { t } = useTranslation()
  const [state, setState] = useState<SwapFormNetworkFeeState & { feeKey?: string }>(idleState)
  const sequence = useRef(0)
  const retriedRequest = useRef<string | null>(null)
  const prepared = useRef<SwapFeeResult | null>(null)
  const preparedKey = useRef<string | null>(null)
  const reviewCache = useRef<{ quoteKey: string; review: RheaSwapReviewView } | null>(null)
  const latest = useRef(input)
  latest.current = input
  const feeKey = swapFeeKey(input)

  useEffect(() => {
    const current = latest.current
    if (retriedRequest.current !== current.liveQuoteKey) retriedRequest.current = null
    if (!current.purpose) return
    const quote = current.quote
    const { swapType, requestedAmount } = current
    const discard = () => {
      discardSwapFee(prepared.current)
      prepared.current = null
      preparedKey.current = null
    }
    if (
      !quote ||
      !current.quoteKey ||
      current.quoteKey !== current.liveQuoteKey ||
      !isRheaSwapQuoteFresh(quote) ||
      !current.tokenIn ||
      !current.tokenOut ||
      !swapType ||
      !requestedAmount
    ) {
      reviewCache.current = null
      discard()
      setState(idleState)
      return
    }
    if (preparedKey.current === feeKey) return
    const previous = reviewCache.current
    const refreshing = Boolean(
      prepared.current?.ready &&
      previous?.quoteKey === current.quoteKey &&
      previous.review.quoteHandle !== quote.quoteHandle
    )
    discard()
    setState(waitingState)
    if (waitingForSwapGasCatalog(current) || (!current.isZecSource && !current.walletOwnedSource))
      return

    const requestSequence = ++sequence.current
    const isCurrent = () => requestSequence === sequence.current
    const quoteKey = current.quoteKey
    void (async () => {
      let review = previous?.review.quoteHandle === quote.quoteHandle ? previous.review : null
      try {
        review ??= await prepareSwapFormReview({ quote, swapType, requestedAmount, isCurrent })
        if (!review || !isCurrent()) return
        const result = await prepareSwapFee(
          { ...current, quote },
          review,
          isCurrent,
          current.purpose === 'wallet-swap' ? t : undefined
        )
        if (!result || !isCurrent()) {
          discardSwapFee(result)
          return
        }
        discard()
        prepared.current = result
        preparedKey.current = feeKey
        if (result.ready) retriedRequest.current = null
        reviewCache.current = { quoteKey, review }
        if (result.depositAddress) latest.current.setDepositAddress(result.depositAddress)
        setState({ ...result, feeKey, review, loading: false })
      } catch (error) {
        if (!isCurrent()) return
        discard()
        if (current.purpose === 'wallet-swap' && isSwapQuotePriceMoved(error)) {
          reviewCache.current = null
          setState(waitingState)
          return
        }
        const issue = getSwapFormFailure(
          error,
          review ? 'fee' : 'review',
          refreshing,
          current.purpose === 'wallet-swap' ? t : undefined
        )
        if (!issue) return
        if (issue.reason === 'expired' && latest.current.quote?.quoteHandle !== quote.quoteHandle)
          return
        if (issue.reason === 'expired' && latest.current.onQuoteExpired) {
          const retry = retriedRequest.current !== quoteKey
          retriedRequest.current = quoteKey
          reviewCache.current = null
          setState(idleState)
          latest.current.onQuoteExpired(retry)
          return
        }
        setState({
          ...idleState,
          feeKey,
          review: previous?.review === review ? review : null,
          required: true,
          ready: false,
          reason: issue.reason,
          error: issue.message
        })
      }
    })()
    return () => {
      sequence.current += 1
    }
  }, [feeKey])

  useEffect(
    () => () => {
      discardSwapFee(prepared.current)
      prepared.current = null
      preparedKey.current = null
    },
    []
  )

  if (!input.purpose && !state.review) return idleState
  if (input.purpose && input.quote && state.feeKey !== feeKey) return waitingState
  if (state.preview && !matchesFeeSource(state.preview, input.walletOwnedSource))
    return waitingState
  return input.isZecSource ? { ...state, required: true } : state
}
