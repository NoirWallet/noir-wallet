import { useEffect, useRef, useState } from 'react'
import type { RheaSwapReviewView } from '@/services/swap/rhea'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import { getRheaSwapErrorMessage } from '@/services/swap/rhea/rhea-swap-client'
import { prepareSwapFormReview } from '@/services/swap/swap-network-fee'
import {
  discardSwapFee,
  prepareSwapFee,
  swapFeeKey,
  waitingForSwapGasCatalog,
  type SwapFeeInput,
  type SwapFeeResult
} from '@/services/swap/swap-fee-workflow'

export interface SwapFormNetworkFeeState extends SwapFeeResult {
  readonly review: RheaSwapReviewView | null
  readonly loading: boolean
}

const idleState: SwapFormNetworkFeeState = {
  review: null,
  evm: null,
  bitcoin: null,
  near: null,
  loading: false,
  required: false,
  ready: true,
  error: null
}

export function useSwapFormNetworkFee(
  input: SwapFeeInput & { readonly setDepositAddress: (address: string) => void }
): SwapFormNetworkFeeState {
  const purpose = input.purpose
  const [state, setState] = useState<SwapFormNetworkFeeState>(idleState)
  const sequence = useRef(0)
  const prepared = useRef<SwapFeeResult | null>(null)
  const reviewCache = useRef<{ quoteHandle: string; review: RheaSwapReviewView } | null>(null)
  // Portfolio refreshes rebuild source objects; gas should follow the quoted intent, not identity.
  const latest = useRef(input)
  latest.current = input
  const feeKey = swapFeeKey(input)

  useEffect(() => {
    const input = latest.current
    const purpose = input.purpose
    const discard = () => {
      discardSwapFee(prepared.current)
      prepared.current = null
    }

    if (
      !purpose ||
      !input.quote ||
      !input.quoteKey ||
      input.quoteKey !== input.liveQuoteKey ||
      !isRheaSwapQuoteFresh(input.quote) ||
      !input.tokenIn ||
      !input.tokenOut ||
      !input.swapType ||
      !input.requestedAmount
    ) {
      sequence.current += 1
      reviewCache.current = null
      discard()
      setState(idleState)
      return
    }

    const requestSequence = ++sequence.current
    const quote = input.quote
    const swapType = input.swapType
    const requestedAmount = input.requestedAmount
    const isCurrent = () => requestSequence === sequence.current
    setState(current => ({
      ...current,
      loading: true,
      error: null,
      ready: false
    }))

    if (waitingForSwapGasCatalog(input)) {
      return () => {
        sequence.current += 1
      }
    }

    void (async () => {
      try {
        const cached =
          reviewCache.current?.quoteHandle === quote.quoteHandle ? reviewCache.current.review : null
        const review =
          cached ??
          (await prepareSwapFormReview({
            quote,
            swapType,
            requestedAmount,
            isCurrent
          }))
        if (!review || !isCurrent()) return
        reviewCache.current = { quoteHandle: quote.quoteHandle, review }

        discard()
        const result = await prepareSwapFee(latest.current, review, isCurrent)
        if (!result || !isCurrent()) {
          discardSwapFee(result)
          return
        }
        prepared.current = result
        if (result.depositAddress) latest.current.setDepositAddress(result.depositAddress)
        setState({ ...result, review, loading: false })
      } catch (error) {
        if (!isCurrent()) return
        discard()
        setState({
          review: reviewCache.current?.review ?? null,
          evm: null,
          bitcoin: null,
          near: null,
          loading: false,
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
    },
    []
  )

  if (!purpose) return idleState
  if (input.isZecSource) {
    return {
      ...state,
      required: true
    }
  }
  return state
}
