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
  const setDepositAddress = useRef(input.setDepositAddress)
  setDepositAddress.current = input.setDepositAddress
  const capabilities = useRef(input.capabilities)
  capabilities.current = input.capabilities
  const feeTier = useRef(input.feeTier)
  feeTier.current = input.feeTier
  // Portfolio refreshes rebuild source objects; gas should follow the quoted intent, not identity.
  const latest = useRef(input)
  latest.current = input
  const feeKey = JSON.stringify([
    purpose,
    input.quote?.quoteHandle ?? null,
    input.quoteKey,
    input.liveQuoteKey,
    input.swapType ?? null,
    input.requestedAmount ?? null,
    input.tokenIn?.assetId ?? null,
    input.tokenOut?.assetId ?? null,
    // Estimates include tier quotes for display; the selected tier still needs its own fee preview.
    input.walletOwnedSource?.family === 'bitcoin' || input.walletOwnedSource?.family === 'evm'
      ? input.feeTier
      : null,
    input.customFee,
    input.stationPaysGas,
    input.gasStationCatalogLoading === true,
    input.executionMode,
    input.walletOwnedSource
      ? [
          input.walletOwnedSource.family,
          input.walletOwnedSource.chain.chain.id,
          input.walletOwnedSource.refundAddress,
          input.walletOwnedSource.sourceAssetId
        ]
      : input.isZecSource
        ? 'zcash'
        : null,
    input.confidentiality ?? null,
    // Callers rebuild this object every render; compare the capability flags instead.
    input.capabilities.transaction,
    input.capabilities.dapp,
    input.capabilities.personalSign,
    input.capabilities.typedData,
    input.capabilities.approval,
    input.capabilities.combinedApproval
  ])

  useEffect(() => {
    const input = latest.current
    const purpose = input.purpose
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

    if (
      (input.walletOwnedSource?.family === 'evm' || input.walletOwnedSource?.family === 'near') &&
      input.gasStationCatalogLoading === true
    ) {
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

        if (review.execution.kind === 'zcash-transfer') {
          if (!review.execution.target || review.execution.amountRaw !== review.amountIn) {
            throw new Error('Zcash transaction amount differs from the quote. Get a new quote.')
          }
          setDepositAddress.current(review.execution.target)
          discardBitcoin()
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
          const estimated = await estimateSwapFormEvmFee({
            source,
            review,
            binding: createBinding(),
            executionMode: input.executionMode,
            capabilities: capabilities.current,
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
            executionMode: input.executionMode,
            stationPaysGas: input.stationPaysGas,
            isCurrent
          })
          if (!near || !isCurrent()) return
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
