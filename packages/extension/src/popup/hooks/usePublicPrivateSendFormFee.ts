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
  createRheaSwapBinding,
  resolveWalletOwnedQuoteAsset,
  selectWalletOwnedQuoteAssetExecution
} from '@/popup/services/quote-deposit-transfer-client'
import { receiveTargetsClient } from '@/popup/services/receive-targets-client'
import { getRheaSwapErrorMessage } from '@/popup/services/rhea-swap-client'
import {
  estimateSwapFormEvmFee,
  previewSwapFormEvmTier,
  prepareSwapFormReview,
  swapFormFeeRequired,
  type SwapFormEvmFeePreview
} from '@/popup/services/swap-form-network-fee'

export interface PublicPrivateSendFormFeeState {
  readonly evm: SwapFormEvmFeePreview | null
  readonly loading: boolean
  readonly required: boolean
  readonly ready: boolean
  readonly error: string | null
}

const idleState: PublicPrivateSendFormFeeState = {
  evm: null,
  loading: false,
  required: false,
  ready: true,
  error: null
}

export function usePublicPrivateSendFormFee(input: {
  readonly enabled: boolean
  readonly quote: RheaSwapQuoteView | null
  readonly tokenIn: RheaSwapToken | null
  readonly tokenOut: RheaSwapToken | null
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly requestedAmount: string | undefined
  readonly portfolio: PortfolioReadModel
  readonly walletId: string | null
  readonly accountId: string | null
  readonly feeSelection: EvmFeeSelection
  readonly stationPaysGas: boolean
  readonly isHardwareWallet: boolean
  readonly isLedgerWallet: boolean
}): PublicPrivateSendFormFeeState {
  const [state, setState] = useState<PublicPrivateSendFormFeeState>(idleState)
  const sequence = useRef(0)
  const settledKey = useRef<string | null>(null)
  const reviewCache = useRef<{ quoteHandle: string; review: RheaSwapReviewView } | null>(null)
  const feeTier: NetworkFeeTier =
    input.feeSelection.kind === 'tier' ? input.feeSelection.tier : 'standard'
  const customFee =
    input.feeSelection.kind === 'tier'
      ? null
      : { approval: state.evm?.afterApproval != null, selection: input.feeSelection }
  const feeKey = JSON.stringify([
    input.quote?.quoteHandle ?? null,
    input.requestedAmount ?? null,
    input.walletId,
    input.accountId,
    input.feeSelection.kind === 'tier' ? 'tier' : input.feeSelection,
    input.stationPaysGas,
    customFee?.approval ?? false
  ])

  useEffect(() => {
    if (
      !input.enabled ||
      !input.quote ||
      !isRheaSwapQuoteFresh(input.quote) ||
      !input.tokenIn ||
      !input.tokenOut ||
      !input.requestedAmount ||
      !input.walletId ||
      !input.accountId
    ) {
      sequence.current += 1
      settledKey.current = null
      reviewCache.current = null
      setState(idleState)
      return
    }

    const requestSequence = ++sequence.current
    const quote = input.quote
    const tokenIn = input.tokenIn
    const tokenOut = input.tokenOut
    const requestedAmount = input.requestedAmount
    const walletId = input.walletId
    const accountId = input.accountId
    const isCurrent = () => requestSequence === sequence.current
    setState({ ...idleState, loading: true, ready: false, required: true })

    void (async () => {
      try {
        const cached =
          reviewCache.current?.quoteHandle === quote.quoteHandle ? reviewCache.current.review : null
        const review =
          cached ??
          (await prepareSwapFormReview({
            quote,
            swapType: input.swapType,
            requestedAmount,
            isCurrent
          }))
        if (!review || !isCurrent()) return
        reviewCache.current = { quoteHandle: quote.quoteHandle, review }

        if (
          review.execution.kind !== 'evm-transaction' &&
          review.execution.kind !== 'evm-signature'
        ) {
          const required = swapFormFeeRequired(review.execution.kind)
          settledKey.current = feeKey
          setState({
            evm: null,
            loading: false,
            required,
            ready: !required,
            error: required ? 'Could not estimate the network fee.' : null
          })
          return
        }

        const receiveTargets = await receiveTargetsClient.getAdditionalTargets({
          keyDomainId: walletId,
          accountId
        })
        if (!isCurrent()) return
        if (!receiveTargets) throw new Error('The selected source asset is unavailable')
        const resolved = resolveWalletOwnedQuoteAsset(tokenIn, input.portfolio, receiveTargets)
        const source = resolved
          ? selectWalletOwnedQuoteAssetExecution(resolved, 'main', undefined, true)
          : null
        if (source?.family !== 'evm') {
          throw new Error('The selected source asset is unavailable')
        }

        const estimated = await estimateSwapFormEvmFee({
          source,
          review,
          binding: createRheaSwapBinding({
            purpose: 'public-private-send',
            source,
            tokenIn,
            tokenOut,
            quote,
            review,
            portfolio: input.portfolio,
            confidentiality: 'basic'
          }),
          executionMode: 'main',
          isHardwareWallet: input.isHardwareWallet,
          isLedgerWallet: input.isLedgerWallet,
          feeTier: 'standard',
          customFee,
          stationPaysGas: input.stationPaysGas,
          allowCombinedApproval: false,
          isCurrent
        })
        if (!isCurrent() || estimated.kind === 'cancelled') return
        if (estimated.kind === 'signature-required') {
          settledKey.current = feeKey
          setState({
            evm: null,
            loading: false,
            required: false,
            ready: true,
            error: null
          })
          return
        }
        if (estimated.kind === 'blocked') {
          settledKey.current = feeKey
          setState({
            evm: null,
            loading: false,
            required: true,
            ready: false,
            error: estimated.notice
          })
          return
        }
        settledKey.current = feeKey
        setState({
          evm: estimated.preview,
          loading: false,
          required: true,
          ready: true,
          error: null
        })
      } catch (error) {
        if (!isCurrent()) return
        settledKey.current = feeKey
        setState({
          evm: null,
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
  }, [
    feeKey,
    input.accountId,
    input.enabled,
    input.isHardwareWallet,
    input.isLedgerWallet,
    input.portfolio,
    input.quote,
    input.requestedAmount,
    input.stationPaysGas,
    input.swapType,
    input.tokenIn,
    input.tokenOut,
    input.walletId
  ])

  if (!input.enabled) return idleState
  if (settledKey.current !== feeKey) {
    return {
      evm: null,
      loading: true,
      required: true,
      ready: false,
      error: null
    }
  }
  if (state.evm && input.feeSelection.kind === 'tier' && state.evm.feeSelection.kind === 'tier') {
    const decimals =
      input.portfolio.assets.find(
        asset =>
          asset.asset.chainId === state.evm!.feeEstimate.chainId && asset.asset.kind === 'native'
      )?.metadata.decimals ?? 18
    const preview = previewSwapFormEvmTier(state.evm, feeTier, decimals)
    const hasTier =
      feeTier === 'standard' ||
      (preview.feeSelection.kind === 'tier' && preview.feeSelection.tier === feeTier)
    return { ...state, evm: hasTier ? preview : null, ready: hasTier }
  }
  return state
}
