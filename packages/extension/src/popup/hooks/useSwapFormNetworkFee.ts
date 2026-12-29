import { useEffect, useRef, useState } from 'react'
import type { RheaSwapReviewView } from '@/services/swap/rhea'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import { getRheaSwapErrorMessage } from '@/services/swap/rhea/rhea-swap-client'
import { prepareSwapFormReview } from '@/services/swap/swap-network-fee'
import {
  discardSwapFee,
  matchesFeeSource,
  prepareSwapFee,
  swapFeeKey,
  waitingForSwapGasCatalog,
  type SwapFeeInput,
  type SwapFeeResult
} from '@/services/swap/swap-fee-workflow'
import type { SwapQuoteReplacement } from './useRheaSwapQuote'

export interface SwapFormNetworkFeeState extends SwapFeeResult {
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
    readonly replacement?: SwapQuoteReplacement | null
    readonly setDepositAddress: (address: string) => void
  }
): SwapFormNetworkFeeState {
  const [state, setState] = useState<SwapFormNetworkFeeState>(idleState)
  const sequence = useRef(0)
  const prepared = useRef<SwapFeeResult | null>(null)
  const preparedKey = useRef<string | null>(null)
  const reviewCache = useRef<{ quoteHandle: string; review: RheaSwapReviewView } | null>(null)
  const latest = useRef(input)
  latest.current = input
  const feeKey = swapFeeKey({ ...input, quote: input.replacement?.quote ?? input.quote })

  useEffect(() => {
    const current = latest.current
    if (!current.purpose) return
    const replacement = current.replacement
    const quote = replacement?.quote ?? current.quote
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
      if (replacement) {
        replacement.finish(false)
        return
      }
      reviewCache.current = null
      discard()
      setState(idleState)
      return
    }
    if (preparedKey.current === feeKey) return
    if (!replacement) {
      discard()
      setState(previous => ({ ...previous, loading: true, error: null, ready: false }))
    }
    if (waitingForSwapGasCatalog(current) || (!current.isZecSource && !current.walletOwnedSource))
      return

    const requestSequence = ++sequence.current
    const isCurrent = () => requestSequence === sequence.current
    void (async () => {
      try {
        const cached =
          reviewCache.current?.quoteHandle === quote.quoteHandle ? reviewCache.current.review : null
        const review =
          cached ?? (await prepareSwapFormReview({ quote, swapType, requestedAmount, isCurrent }))
        if (!review || !isCurrent()) return
        if (!replacement) reviewCache.current = { quoteHandle: quote.quoteHandle, review }
        const result = await prepareSwapFee({ ...current, quote }, review, isCurrent)
        if (!result || !isCurrent() || (replacement && !replacement.finish(result.ready))) {
          discardSwapFee(result)
          return
        }
        discard()
        prepared.current = result
        preparedKey.current = feeKey
        reviewCache.current = { quoteHandle: quote.quoteHandle, review }
        if (result.depositAddress) latest.current.setDepositAddress(result.depositAddress)
        setState({ ...result, review, loading: false })
      } catch (error) {
        if (!isCurrent()) return
        if (replacement) {
          replacement.finish(false)
          return
        }
        discard()
        setState({
          ...idleState,
          review:
            reviewCache.current?.quoteHandle === quote.quoteHandle
              ? reviewCache.current.review
              : null,
          required: true,
          ready: false,
          error: getRheaSwapErrorMessage(error)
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
  if (state.preview && !matchesFeeSource(state.preview, input.walletOwnedSource))
    return waitingState
  return input.isZecSource ? { ...state, required: true } : state
}
