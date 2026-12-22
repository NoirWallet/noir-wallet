import { useEffect, useRef, useState } from 'react'
import type {
  RheaSwapQuoteView,
  RheaSwapReviewView,
  RheaSwapToken
} from '@/core/services/rhea-swap'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { PortfolioReadModel } from '@/core/portfolio'
import { isRheaSwapQuoteFresh } from '@/core/services/rhea-swap/rhea-swap-quote-validity'
import {
  quoteDepositTransferClient,
  type QuoteDepositExecutionMode,
  type WalletOwnedQuoteAsset
} from '@/popup/services/quote-deposit-transfer-client'
import {
  createOrdinarySwapFormBinding,
  estimateOrdinarySwapFormEvmFee,
  swapFormFeeEnabled,
  prepareOrdinarySwapFormBitcoinFee,
  prepareOrdinarySwapFormReview,
  swapFormFeeErrorMessage,
  swapFormFeeRequired,
  type SwapFormBitcoinFeePreview,
  type SwapFormEvmFeePreview
} from '@/popup/services/swap-form-network-fee'

export interface SwapFormNetworkFeeState {
  readonly review: RheaSwapReviewView | null
  readonly evm: SwapFormEvmFeePreview | null
  readonly bitcoin: SwapFormBitcoinFeePreview | null
  readonly loading: boolean
  readonly required: boolean
  readonly ready: boolean
  readonly error: string | null
}

const idleState: SwapFormNetworkFeeState = {
  review: null,
  evm: null,
  bitcoin: null,
  loading: false,
  required: false,
  ready: true,
  error: null
}

export function useSwapFormNetworkFee(input: {
  readonly ordinarySwap: boolean
  readonly crossChainSend?: boolean
  readonly shieldConfidentialSwap: boolean
  readonly viewStep: 'input' | 'review' | 'approval-pending'
  readonly recoveringApproval: boolean
  readonly preparingReview: boolean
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
  readonly gasStationSupported?: boolean
  readonly gasStationCatalogLoading?: boolean
  readonly isHardwareWallet: boolean
  readonly isLedgerWallet: boolean
  readonly confidentiality?: 'basic'
  readonly setDepositAddress: (address: string) => void
}): SwapFormNetworkFeeState {
  const enabled = swapFormFeeEnabled(input)
  const [state, setState] = useState<SwapFormNetworkFeeState>(idleState)
  const sequence = useRef(0)
  const bitcoinPrepared = useRef<SwapFormBitcoinFeePreview['prepared'] | null>(null)
  const reviewCache = useRef<{ quoteHandle: string; review: RheaSwapReviewView } | null>(null)
  const setDepositAddress = input.setDepositAddress
  const feeKey = JSON.stringify([
    input.quote?.quoteHandle ?? null,
    input.liveQuoteKey,
    input.feeTier,
    input.customFee,
    input.stationPaysGas,
    input.gasStationSupported === true,
    input.gasStationCatalogLoading === true,
    input.executionMode,
    input.walletOwnedSource?.family ?? (input.isZecSource ? 'zcash' : null)
  ])

  useEffect(() => {
    const discardBitcoin = () => {
      const prepared = bitcoinPrepared.current
      bitcoinPrepared.current = null
      if (prepared) void quoteDepositTransferClient.reject(prepared).catch(() => {})
    }

    if (
      !enabled ||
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
      discardBitcoin()
      setState(idleState)
      return
    }

    const requestSequence = ++sequence.current
    const quote = input.quote
    const tokenIn = input.tokenIn
    const tokenOut = input.tokenOut
    const swapType = input.swapType
    const requestedAmount = input.requestedAmount
    const isCurrent = () => requestSequence === sequence.current
    setState(current => ({
      ...current,
      loading: true,
      error: null,
      ready: false
    }))

    if (input.walletOwnedSource?.family === 'evm' && input.gasStationCatalogLoading === true) {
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
          (await prepareOrdinarySwapFormReview({
            quote,
            tokenIn,
            tokenOut,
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
          setState({
            review,
            evm: null,
            bitcoin: null,
            loading: false,
            required: true,
            ready: true,
            error: null
          })
          return
        }

        if (!input.walletOwnedSource) {
          throw new Error('The selected source asset is unavailable')
        }

        if (
          input.walletOwnedSource.family === 'evm' &&
          (review.execution.kind === 'evm-transaction' || review.execution.kind === 'evm-signature')
        ) {
          const binding = createOrdinarySwapFormBinding({
            source: input.walletOwnedSource,
            tokenIn,
            tokenOut,
            quote,
            review,
            portfolio: input.portfolio,
            confidentiality: input.confidentiality
          })
          const estimated = await estimateOrdinarySwapFormEvmFee({
            source: input.walletOwnedSource,
            review,
            binding,
            executionMode: input.executionMode,
            isHardwareWallet: input.isHardwareWallet,
            isLedgerWallet: input.isLedgerWallet,
            feeTier: input.feeTier,
            customFee: input.customFee,
            stationPaysGas: input.stationPaysGas,
            allowStationFallback: input.gasStationSupported === true,
            isCurrent
          })
          if (!isCurrent() || estimated.kind === 'cancelled') return
          discardBitcoin()
          if (estimated.kind === 'signature-required') {
            setState({
              review,
              evm: null,
              bitcoin: null,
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
            loading: false,
            required: true,
            ready: true,
            error: null
          })
          return
        }

        if (
          input.walletOwnedSource.family === 'bitcoin' &&
          review.execution.kind === 'bitcoin-transfer'
        ) {
          const binding = createOrdinarySwapFormBinding({
            source: input.walletOwnedSource,
            tokenIn,
            tokenOut,
            quote,
            review,
            portfolio: input.portfolio,
            confidentiality: input.confidentiality
          })
          discardBitcoin()
          const bitcoin = await prepareOrdinarySwapFormBitcoinFee({
            source: input.walletOwnedSource,
            review,
            binding,
            feeTier: input.feeTier,
            executionMode: input.executionMode,
            isCurrent
          })
          if (!bitcoin || !isCurrent()) {
            if (bitcoin) void quoteDepositTransferClient.reject(bitcoin.prepared).catch(() => {})
            return
          }
          bitcoinPrepared.current = bitcoin.prepared
          setState({
            review,
            evm: null,
            bitcoin,
            loading: false,
            required: true,
            ready: true,
            error: null
          })
          return
        }

        discardBitcoin()
        setState({
          review,
          evm: null,
          bitcoin: null,
          loading: false,
          required: false,
          ready: true,
          error: null
        })
      } catch (error) {
        if (!isCurrent()) return
        discardBitcoin()
        setState({
          review: reviewCache.current?.review ?? null,
          evm: null,
          bitcoin: null,
          loading: false,
          required: true,
          ready: false,
          error: swapFormFeeErrorMessage(error)
        })
      }
    })()

    return () => {
      sequence.current += 1
    }
  }, [
    enabled,
    feeKey,
    input.quote,
    input.quoteKey,
    input.liveQuoteKey,
    input.swapType,
    input.requestedAmount,
    input.tokenIn,
    input.tokenOut,
    input.portfolio,
    input.walletOwnedSource,
    input.isZecSource,
    input.executionMode,
    input.feeTier,
    input.customFee,
    input.stationPaysGas,
    input.gasStationSupported,
    input.gasStationCatalogLoading,
    input.isHardwareWallet,
    input.isLedgerWallet,
    input.confidentiality,
    setDepositAddress
  ])

  useEffect(
    () => () => {
      const prepared = bitcoinPrepared.current
      bitcoinPrepared.current = null
      if (prepared) void quoteDepositTransferClient.reject(prepared).catch(() => {})
    },
    []
  )

  if (!enabled) return idleState
  if (input.isZecSource) {
    return {
      ...state,
      required: true
    }
  }
  return state
}
