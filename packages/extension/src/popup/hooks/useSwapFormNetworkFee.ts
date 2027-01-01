import { useEffect, useRef, useState } from 'react'
import type { RheaSwapQuoteView, RheaSwapReviewView, RheaSwapToken } from '@/services/swap/rhea'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import {
  isSwapQuotePriceMoved,
  swapQuoteIssue,
  type SwapQuoteIssue
} from '@/services/swap/swap-quote-error-message'
import { useTranslation } from '@/i18n'
import { getSwapFormFailure, prepareSwapFormReview } from '@/services/swap/swap-network-fee'
import { reviewedZcashDepositAmount } from '@/services/swap/quote-payment'

interface SwapFormInput {
  readonly purpose: 'wallet-swap' | 'private-swap' | null
  readonly quote: RheaSwapQuoteView | null
  readonly quoteKey: string | null
  readonly liveQuoteKey: string | null
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly requestedAmount?: string
  readonly tokenIn: RheaSwapToken | null
  readonly tokenOut: RheaSwapToken | null
  readonly setDepositAddress: (address: string) => void
  readonly onQuoteExpired?: (retry: boolean) => void
}

interface FormReview {
  key: string
  review: RheaSwapReviewView | null
  issue: SwapQuoteIssue | null
}

export function useSwapFormNetworkFee(input: SwapFormInput) {
  const { t } = useTranslation()
  const [state, setState] = useState<FormReview | null>(null)
  const retriedRequest = useRef<string | null>(null)
  const prepared = useRef<{ key: string; quoteKey: string } | null>(null)
  const latest = useRef(input)
  latest.current = input
  const key = JSON.stringify([
    input.purpose,
    input.quote?.quoteHandle,
    input.quoteKey,
    input.liveQuoteKey,
    input.swapType,
    input.requestedAmount,
    input.tokenIn?.assetId,
    input.tokenOut?.assetId
  ])

  useEffect(() => {
    const { purpose, quote, quoteKey, liveQuoteKey, swapType, requestedAmount, tokenIn, tokenOut } =
      latest.current
    if (retriedRequest.current !== liveQuoteKey) retriedRequest.current = null
    if (!purpose) return
    if (
      !quote ||
      !quoteKey ||
      quoteKey !== liveQuoteKey ||
      !isRheaSwapQuoteFresh(quote) ||
      !tokenIn ||
      !tokenOut ||
      !requestedAmount
    ) {
      prepared.current = null
      setState(null)
      return
    }
    if (prepared.current?.key === key) return
    let active = true
    const isCurrent = () =>
      active &&
      latest.current.quote?.quoteHandle === quote.quoteHandle &&
      latest.current.liveQuoteKey === quoteKey
    const refreshing = prepared.current?.quoteKey === quoteKey
    prepared.current = null
    const translate = purpose === 'wallet-swap' ? t : undefined
    void (async () => {
      try {
        const review = await prepareSwapFormReview({ quote, swapType, requestedAmount, isCurrent })
        if (!review || !isCurrent()) return
        const address = review.execution.target
        if (!address || !reviewedZcashDepositAmount(quote, review, address)) {
          setState({ key, review: null, issue: swapQuoteIssue('details-changed', translate) })
          return
        }
        retriedRequest.current = null
        prepared.current = { key, quoteKey }
        latest.current.setDepositAddress(address)
        setState({ key, review, issue: null })
      } catch (error) {
        if (!isCurrent()) return
        if (purpose === 'wallet-swap' && isSwapQuotePriceMoved(error)) return
        const issue = getSwapFormFailure(error, refreshing, translate)
        if (!issue) return
        if (issue.reason === 'expired' && latest.current.onQuoteExpired) {
          const retry = retriedRequest.current !== quoteKey
          retriedRequest.current = quoteKey
          setState(null)
          latest.current.onQuoteExpired(retry)
          return
        }
        setState({ key, review: null, issue })
      }
    })()
    return () => {
      active = false
    }
  }, [key])

  if (!input.purpose)
    return state?.review && state.review.quoteHandle === input.quote?.quoteHandle ? state : null
  return state?.key === key ? state : null
}
