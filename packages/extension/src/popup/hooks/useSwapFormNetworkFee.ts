import { useEffect, useRef, useState } from 'react'
import type { EvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import type {
  PrivateQuotePurpose,
  RheaSwapQuoteView,
  RheaSwapReviewView,
  RheaSwapToken
} from '@/core/services/rhea-swap'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { PortfolioReadModel } from '@/core/portfolio'
import { isRheaSwapQuoteFresh } from '@/core/services/rhea-swap/rhea-swap-quote-validity'
import {
  createRheaSwapBinding,
  quoteDepositTransferClient,
  type QuoteDepositExecutionMode,
  type WalletOwnedQuoteAsset
} from '@/popup/services/quote-deposit-transfer-client'
import { getRheaSwapErrorMessage } from '@/popup/services/rhea-swap-client'
import type { SwapQuoteReplacement } from './useRheaSwapQuote'
import {
  estimateSwapFormEvmFee,
  estimateSwapFormNearFee,
  prepareSwapFormBitcoinFee,
  prepareSwapFormReview,
  swapFormFeeRequired,
  type SwapFormBitcoinFeePreview,
  type SwapFormEvmFeePreview,
  type SwapFormNearFeePreview
} from '@/popup/services/swap-form-network-fee'

export interface SwapFormNetworkFeeState {
  readonly review: RheaSwapReviewView | null
  readonly evm: SwapFormEvmFeePreview | null
  readonly bitcoin: SwapFormBitcoinFeePreview | null
  readonly near: SwapFormNearFeePreview | null
  readonly loading: boolean
  readonly required: boolean
  readonly ready: boolean
  readonly error: string | null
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

export function useSwapFormNetworkFee(input: {
  readonly purpose: PrivateQuotePurpose | null
  readonly quote: RheaSwapQuoteView | null
  readonly replacement: SwapQuoteReplacement | null
  readonly quoteKey: string | null
  readonly liveQuoteKey: string | null
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT' | undefined
  readonly requestedAmount: string | undefined
  readonly tokenIn: RheaSwapToken | null
  readonly tokenOut: RheaSwapToken | null
  readonly portfolio: PortfolioReadModel | null
  readonly walletOwnedSource: WalletOwnedQuoteAsset | null
  readonly isZecSource: boolean
  readonly executionMode: QuoteDepositExecutionMode
  readonly feeTier: NetworkFeeTier
  readonly customFee: Readonly<{ approval: boolean; selection: EvmFeeSelection }> | null
  readonly stationPaysGas: boolean
  readonly gasStationCatalogLoading?: boolean
  readonly capabilities: EvmExecutionCapabilities
  readonly confidentiality?: 'basic'
  readonly setDepositAddress: (address: string) => void
}): SwapFormNetworkFeeState {
  const purpose = input.purpose
  const quote = input.replacement?.quote ?? input.quote
  const [state, setState] = useState<SwapFormNetworkFeeState>(idleState)
  const sequence = useRef(0)
  const bitcoinPrepared = useRef<SwapFormBitcoinFeePreview['prepared'] | null>(null)
  const reviewCache = useRef<{ quoteHandle: string; review: RheaSwapReviewView } | null>(null)
  const estimatedQuoteHandle = useRef<string | null>(null)
  const latest = useRef(input)
  latest.current = input
  const setDepositAddress = input.setDepositAddress
  const feeTier = useRef(input.feeTier)
  feeTier.current = input.feeTier
  const sourceReady = input.isZecSource || Boolean(input.walletOwnedSource)
  const catalogReady = !(
    (input.walletOwnedSource?.family === 'evm' || input.walletOwnedSource?.family === 'near') &&
    input.gasStationCatalogLoading === true
  )
  // Gas estimation follows the swap quote. Portfolio, fee-tier, and catalog refreshes must not
  // start another estimate while the same quote is still current.
  const estimateKey = JSON.stringify([
    quote?.quoteHandle ?? null,
    input.quoteKey,
    input.liveQuoteKey,
    sourceReady,
    catalogReady,
    input.isZecSource,
    input.walletOwnedSource?.family ?? (input.isZecSource ? 'zcash' : null)
  ])

  useEffect(() => {
    const current = latest.current
    const discardBitcoin = () => {
      const prepared = bitcoinPrepared.current
      bitcoinPrepared.current = null
      if (prepared) void quoteDepositTransferClient.reject(prepared).catch(() => {})
    }

    // Keep the estimate from the current quote while the review step is open.
    if (!current.purpose) return

    if (
      !quote ||
      !current.quoteKey ||
      current.quoteKey !== current.liveQuoteKey ||
      !isRheaSwapQuoteFresh(quote) ||
      !current.tokenIn ||
      !current.tokenOut ||
      !current.swapType ||
      !current.requestedAmount
    ) {
      if (current.replacement) {
        current.replacement.finish(false)
        return
      }
      sequence.current += 1
      reviewCache.current = null
      estimatedQuoteHandle.current = null
      discardBitcoin()
      setState(idleState)
      return
    }

    if (
      estimatedQuoteHandle.current === quote.quoteHandle &&
      reviewCache.current?.quoteHandle === quote.quoteHandle
    ) {
      return
    }

    const requestSequence = ++sequence.current
    const replacement = current.replacement
    const tokenIn = current.tokenIn
    const tokenOut = current.tokenOut
    const swapType = current.swapType
    const requestedAmount = current.requestedAmount
    const isCurrent = () => requestSequence === sequence.current
    const publish = (next: SwapFormNetworkFeeState) => {
      if (replacement && !replacement.finish(next.ready)) {
        if (next.bitcoin)
          void quoteDepositTransferClient.reject(next.bitcoin.prepared).catch(() => {})
        return
      }
      discardBitcoin()
      estimatedQuoteHandle.current = quote.quoteHandle
      if (replacement && next.review)
        reviewCache.current = { quoteHandle: quote.quoteHandle, review: next.review }
      bitcoinPrepared.current = next.bitcoin?.prepared ?? null
      const execution = next.review?.execution
      if (next.ready && execution?.kind === 'zcash-transfer' && execution.target)
        setDepositAddress(execution.target)
      setState(next)
    }
    if (!replacement) {
      setState(current => ({ ...current, loading: true, error: null, ready: false }))
    }

    if (
      (current.walletOwnedSource?.family === 'evm' ||
        current.walletOwnedSource?.family === 'near') &&
      current.gasStationCatalogLoading === true
    ) {
      return () => {
        sequence.current += 1
      }
    }

    if (!current.isZecSource && !current.walletOwnedSource) {
      return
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
        if (!replacement) reviewCache.current = { quoteHandle: quote.quoteHandle, review }

        if (review.execution.kind === 'zcash-transfer') {
          if (!review.execution.target || review.execution.amountRaw !== review.amountIn) {
            throw new Error('Zcash transaction amount differs from the quote. Get a new quote.')
          }
          publish({ ...idleState, review, required: true })
          return
        }

        if (!current.walletOwnedSource) {
          throw new Error('The selected source asset is unavailable')
        }

        const source = current.walletOwnedSource
        const createBinding = () =>
          createRheaSwapBinding({
            source,
            purpose: current.purpose!,
            tokenIn,
            tokenOut,
            quote,
            review,
            portfolio: current.portfolio,
            confidentiality: current.confidentiality
          })
        if (
          source.family === 'evm' &&
          (review.execution.kind === 'evm-transaction' || review.execution.kind === 'evm-signature')
        ) {
          const estimated = await estimateSwapFormEvmFee({
            source,
            review,
            binding: createBinding(),
            executionMode: current.executionMode,
            capabilities: current.capabilities,
            feeTier: feeTier.current,
            customFee: current.customFee,
            stationPaysGas: current.stationPaysGas,
            allowCombinedApproval: true,
            isCurrent
          })
          if (!isCurrent() || estimated.kind === 'cancelled') return
          if (estimated.kind === 'signature-required') {
            publish({ ...idleState, review })
            return
          }
          if (estimated.kind === 'blocked') {
            publish({
              ...idleState,
              review,
              required: swapFormFeeRequired(review.execution.kind),
              ready: false,
              error: estimated.notice
            })
            return
          }
          publish({ ...idleState, review, evm: estimated.preview, required: true })
          return
        }

        if (source.family === 'bitcoin' && review.execution.kind === 'bitcoin-transfer') {
          const bitcoin = await prepareSwapFormBitcoinFee({
            source,
            review,
            binding: createBinding(),
            feeTier: feeTier.current,
            executionMode: current.executionMode,
            isCurrent
          })
          if (!bitcoin || !isCurrent()) {
            if (bitcoin) void quoteDepositTransferClient.reject(bitcoin.prepared).catch(() => {})
            return
          }
          publish({ ...idleState, review, bitcoin, required: true })
          return
        }

        if (source.family === 'near' && review.execution.kind === 'near-transaction-batch') {
          const near = await estimateSwapFormNearFee({
            source,
            review,
            binding: createBinding(),
            executionMode: current.executionMode,
            stationPaysGas: current.stationPaysGas,
            isCurrent
          })
          if (!near || !isCurrent()) return
          publish({ ...idleState, review, near, required: true })
          return
        }

        publish({ ...idleState, review })
      } catch (error) {
        if (!isCurrent()) return
        publish({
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
  }, [estimateKey, setDepositAddress])

  useEffect(
    () => () => {
      const prepared = bitcoinPrepared.current
      bitcoinPrepared.current = null
      if (prepared) void quoteDepositTransferClient.reject(prepared).catch(() => {})
    },
    []
  )

  if (!purpose && !state.review) return idleState
  if (input.isZecSource) {
    return {
      ...state,
      required: true
    }
  }
  return state
}
