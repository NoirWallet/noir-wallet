import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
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
import { getRheaSwapQuoteFailure } from '@/popup/services/rhea-swap-client'
import { SWAP_QUOTE_EXPIRED } from '@/popup/services/swap-quote-error-message'
import {
  estimateSwapFormEvmFee,
  prepareSwapFormBitcoinFee,
  prepareSwapFormReview,
  swapFormEvmWalletKey,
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
  readonly isHardwareWallet: boolean
  readonly isLedgerWallet: boolean
  readonly confidentiality?: 'basic'
  readonly setDepositAddress: (address: string) => void
  readonly onQuoteExpired?: (retry: boolean) => void
}): SwapFormNetworkFeeState {
  const purpose = input.purpose
  const [state, setState] = useState<SwapFormNetworkFeeState>(idleState)
  const sequence = useRef(0)
  const retriedQuoteKey = useRef<string | null>(null)
  const handleQuoteExpired = useEffectEvent(() => {
    if (!input.onQuoteExpired || !input.quoteKey) return false
    const retry = retriedQuoteKey.current !== input.quoteKey
    retriedQuoteKey.current = input.quoteKey
    input.onQuoteExpired(retry)
    return true
  })
  useEffect(() => {
    if (retriedQuoteKey.current !== input.quoteKey || (state.ready && state.review)) {
      retriedQuoteKey.current = null
    }
  }, [input.quoteKey, state.ready, state.review])
  const bitcoinPrepared = useRef<SwapFormBitcoinFeePreview['prepared'] | null>(null)
  const reviewCache = useRef<{ quoteHandle: string; review: RheaSwapReviewView } | null>(null)
  const readInput = useEffectEvent(() => input)
  const { walletOwnedSource, portfolio, tokenOut } = input
  const evmWalletKey = useMemo(
    () => swapFormEvmWalletKey({ walletOwnedSource, portfolio, tokenOut }),
    [walletOwnedSource, portfolio, tokenOut]
  )
  const feeTier = useRef(input.feeTier)
  feeTier.current = input.feeTier
  const customFeeKey = JSON.stringify(input.customFee)
  const bitcoinFeeTier = walletOwnedSource?.family === 'bitcoin' ? input.feeTier : null

  useEffect(() => {
    const input = readInput()
    const discardBitcoin = () => {
      const prepared = bitcoinPrepared.current
      bitcoinPrepared.current = null
      if (prepared) void quoteDepositTransferClient.reject(prepared).catch(() => {})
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
      discardBitcoin()
      setState(idleState)
      return
    }

    const requestSequence = ++sequence.current
    const quote = input.quote
    const requestKey = input.quoteKey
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

    let stage = 'rhea-prepare'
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
        stage = 'rhea-prepare-execution'

        if (review.execution.kind === 'zcash-transfer') {
          if (!review.execution.target || review.execution.amountRaw !== review.amountIn) {
            throw new Error('Zcash transaction amount differs from the quote. Get a new quote.')
          }
          input.setDepositAddress(review.execution.target)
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

        const source = input.walletOwnedSource
        const createBinding = () =>
          createRheaSwapBinding({
            source,
            purpose,
            tokenIn,
            tokenOut,
            quote,
            review,
            portfolio: input.portfolio,
            confidentiality: input.confidentiality
          })
        if (
          source.family === 'evm' &&
          (review.execution.kind === 'evm-transaction' || review.execution.kind === 'evm-signature')
        ) {
          stage = 'evm-estimate-swap'
          const estimated = await estimateSwapFormEvmFee({
            source,
            review,
            binding: createBinding(),
            executionMode: input.executionMode,
            isHardwareWallet: input.isHardwareWallet,
            isLedgerWallet: input.isLedgerWallet,
            feeTier: feeTier.current,
            customFee: input.customFee,
            stationPaysGas: input.stationPaysGas,
            allowCombinedApproval: true,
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

        if (source.family === 'bitcoin' && review.execution.kind === 'bitcoin-transfer') {
          discardBitcoin()
          const bitcoin = await prepareSwapFormBitcoinFee({
            source,
            review,
            binding: createBinding(),
            feeTier: feeTier.current,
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
        const { message } = getRheaSwapQuoteFailure(error, {
          stage,
          ordinarySwap: purpose === 'wallet-swap' || purpose === 'private-swap',
          quote,
          quoteKey: input.liveQuoteKey,
          requestKey
        })
        if (message === SWAP_QUOTE_EXPIRED && handleQuoteExpired()) return
        setState({
          review: reviewCache.current?.review ?? null,
          evm: null,
          bitcoin: null,
          loading: false,
          required: true,
          ready: false,
          error: message
        })
      }
    })()

    return () => {
      sequence.current += 1
    }
  }, [
    purpose,
    evmWalletKey,
    customFeeKey,
    bitcoinFeeTier,
    evmWalletKey === null ? input.quote : input.quote?.quoteHandle,
    input.quoteKey,
    input.liveQuoteKey,
    input.swapType,
    input.requestedAmount,
    evmWalletKey === null ? input.tokenIn : input.tokenIn?.assetId,
    evmWalletKey === null ? tokenOut : tokenOut?.assetId,
    evmWalletKey === null ? portfolio : null,
    evmWalletKey === null ? walletOwnedSource : null,
    input.isZecSource,
    input.executionMode,
    input.stationPaysGas,
    input.gasStationCatalogLoading,
    input.isHardwareWallet,
    input.isLedgerWallet,
    input.confidentiality
  ])

  useEffect(
    () => () => {
      const prepared = bitcoinPrepared.current
      bitcoinPrepared.current = null
      if (prepared) void quoteDepositTransferClient.reject(prepared).catch(() => {})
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
