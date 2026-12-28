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
    input.quote?.quoteHandle ?? null,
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
      !current.quote ||
      !current.quoteKey ||
      current.quoteKey !== current.liveQuoteKey ||
      !isRheaSwapQuoteFresh(current.quote) ||
      !current.tokenIn ||
      !current.tokenOut ||
      !current.swapType ||
      !current.requestedAmount
    ) {
      sequence.current += 1
      reviewCache.current = null
      estimatedQuoteHandle.current = null
      discardBitcoin()
      setState(idleState)
      return
    }

    if (
      estimatedQuoteHandle.current === current.quote.quoteHandle &&
      reviewCache.current?.quoteHandle === current.quote.quoteHandle
    ) {
      return
    }

    const requestSequence = ++sequence.current
    const quote = current.quote
    const tokenIn = current.tokenIn
    const tokenOut = current.tokenOut
    const swapType = current.swapType
    const requestedAmount = current.requestedAmount
    const isCurrent = () => requestSequence === sequence.current
    setState(prev => ({
      ...prev,
      loading: true,
      error: null,
      ready: false
    }))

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
        reviewCache.current = { quoteHandle: quote.quoteHandle, review }

        if (review.execution.kind === 'zcash-transfer') {
          if (!review.execution.target || review.execution.amountRaw !== review.amountIn) {
            throw new Error('Zcash transaction amount differs from the quote. Get a new quote.')
          }
          setDepositAddress(review.execution.target)
          discardBitcoin()
          estimatedQuoteHandle.current = quote.quoteHandle
          setState({
            review,
            evm: null,
            bitcoin: null,
            near: null,
            loading: false,
            required: true,
            ready: true,
            error: null
          })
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
          discardBitcoin()
          estimatedQuoteHandle.current = quote.quoteHandle
          if (estimated.kind === 'signature-required') {
            setState({
              review,
              evm: null,
              bitcoin: null,
              near: null,
              loading: false,
              required: false,
              ready: true,
              error: null
            })
            return
          }
          if (estimated.kind === 'blocked') {
            setState({
              review,
              evm: null,
              bitcoin: null,
              near: null,
              loading: false,
              required: swapFormFeeRequired(review.execution.kind),
              ready: false,
              error: estimated.notice
            })
            return
          }
          setState({
            review,
            evm: estimated.preview,
            bitcoin: null,
            near: null,
            loading: false,
            required: true,
            ready: true,
            error: null
          })
          return
        }

        if (source.family === 'bitcoin' && review.execution.kind === 'bitcoin-transfer') {
          discardBitcoin()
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
          bitcoinPrepared.current = bitcoin.prepared
          estimatedQuoteHandle.current = quote.quoteHandle
          setState({
            review,
            evm: null,
            bitcoin,
            near: null,
            loading: false,
            required: true,
            ready: true,
            error: null
          })
          return
        }

        if (source.family === 'near' && review.execution.kind === 'near-transaction-batch') {
          discardBitcoin()
          const near = await estimateSwapFormNearFee({
            source,
            review,
            binding: createBinding(),
            executionMode: current.executionMode,
            stationPaysGas: current.stationPaysGas,
            isCurrent
          })
          if (!near || !isCurrent()) return
          estimatedQuoteHandle.current = quote.quoteHandle
          setState({
            review,
            evm: null,
            bitcoin: null,
            near,
            loading: false,
            required: true,
            ready: true,
            error: null
          })
          return
        }

        discardBitcoin()
        estimatedQuoteHandle.current = quote.quoteHandle
        setState({
          review,
          evm: null,
          bitcoin: null,
          near: null,
          loading: false,
          required: false,
          ready: true,
          error: null
        })
      } catch (error) {
        if (!isCurrent()) return
        discardBitcoin()
        estimatedQuoteHandle.current = quote.quoteHandle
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
