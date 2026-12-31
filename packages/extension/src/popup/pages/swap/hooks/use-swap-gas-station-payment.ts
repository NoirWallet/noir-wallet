import { useMemo, useRef, useState } from 'react'
import { useNetworkFeePayerReset } from '@/popup/pages/gas-station/gas-panel'
import type {
  NetworkFeeHandle,
  NetworkFeeState,
  NetworkFeeTransaction,
  NetworkFeeQuote
} from '@/popup/pages/gas-station/gas-panel'
import { reviewFeeControls, swapFeeControls } from '@/services/swap/swap-fee-workflow'
import { clusterNetworkFeeDetails } from '@/services/shield/funding/client'
import { getQuoteDepositReviewFee } from '@/services/swap/quote-deposit-transfer-client'
import { nearSwapWalletFeeRaw } from '@/services/swap/swap-page-model'
import {
  estimateSwapFormEvmFee,
  rheaEvmPreparedMaximumFeeWei,
  swapFormEvmTierPreviews
} from '@/services/swap/swap-network-fee'
import type { usePublicIncognitoSwap } from './use-public-incognito-swap'
import type { usePrivateSwap } from './use-private-swap'
import { useSwapStore, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'

export function useSwapGasStationPayment(
  publicSwap: ReturnType<typeof usePublicIncognitoSwap> | null,
  privateSwap: ReturnType<typeof usePrivateSwap> | null
) {
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const quoteHandle = useSwapWorkflowState(state => state.quote?.quoteHandle)
  const quoteKey = useSwapWorkflowState(state => state.quoteKey)
  const confidentialRequest = useSwapWorkflowState(state => state.confidentialRequest)
  const confidentialReview = useSwapWorkflowState(state => state.confidentialReview)
  const preparedTransfer = useSwapWorkflowState(state => state.preparedTransfer)
  const signingReview = useSwapWorkflowState(state => state.signingReview)
  const review = useSwapWorkflowState(state => state.review)
  const pendingApproval = useSwapWorkflowState(state => state.pendingApproval)
  const gasFeeDetails = useSwapWorkflowState(state => state.gasFeeDetails)
  const standard = useSwapWorkflowState(state => state.gasDisplayTierFeeWei?.standard)
  const feeRef = useRef<NetworkFeeHandle>(null)
  const [feeState, setFeeState] = useState<NetworkFeeState | null>(null)
  useNetworkFeePayerReset(setFeeState, viewStep !== 'input')
  const source = publicSwap?.walletOwnedSource
  const { getState } = useSwapStore()
  const tier = useSwapWorkflowState(state => state.networkFeeTier)
  const customFee = useSwapWorkflowState(state => state.gasCustomFee)
  const mode = publicSwap?.sourceMode
  const capabilities = publicSwap?.sourceCapabilities
  const reviewedTier = customFee ? undefined : tier
  const controls = useMemo(
    () => reviewFeeControls(preparedTransfer, reviewedTier, mode),
    [preparedTransfer, reviewedTier, mode]
  )
  const loadTierPreviews = useMemo(() => {
    const combined = pendingApproval?.combined
    if (!combined) return controls.loadTierPreviews
    if (!review || !mode || !capabilities || preparedTransfer?.family !== 'evm') return undefined
    const { source } = preparedTransfer
    if (source.family !== 'evm') return undefined
    const { decimals, symbol } = source.networkFeeAsset.metadata
    const isCurrent = () => getState().preparedTransfer === preparedTransfer
    return async () => {
      const result = await estimateSwapFormEvmFee({
        source,
        review,
        binding: combined.binding,
        executionMode: mode,
        capabilities,
        feeTier: tier,
        customFee,
        stationPaysGas: false,
        allowCombinedApproval: true,
        isCurrent
      })
      return isCurrent() && result.kind === 'estimated' && result.preview.afterApproval?.combined
        ? swapFormEvmTierPreviews(result.preview, decimals, symbol, reviewedTier)
        : {}
    }
  }, [
    pendingApproval,
    controls,
    review,
    mode,
    capabilities,
    preparedTransfer,
    getState,
    tier,
    customFee,
    reviewedTier
  ])
  const draft = privateSwap?.confidential
  let prefetchTransaction: NetworkFeeTransaction | undefined
  let transaction: NetworkFeeTransaction | undefined
  let fee: NetworkFeeQuote | null = null
  if (
    viewStep === 'review' &&
    draft?.from &&
    confidentialRequest &&
    confidentialReview?.sourceNetworkFee
  ) {
    const { sourceNetworkFee } = confidentialReview
    transaction = {
      intentKey: JSON.stringify(confidentialRequest),
      chainId: confidentialRequest.source.chainId,
      family: draft.from.chain.chain.family,
      sourceDomain: confidentialRequest.sourceDomain,
      assetKind: draft.from.asset.asset.kind,
      amountRaw: confidentialRequest.source.amountRaw,
      action: { kind: 'confidential-plan', planId: confidentialReview.planId },
      sourceAddress: confidentialReview.sourceAddress,
      nativeAvailableRaw: draft.nativeFeeRaw,
      nativeSymbol: sourceNetworkFee.symbol,
      nativeDecimals: sourceNetworkFee.decimals
    }
    fee = {
      ...sourceNetworkFee,
      details:
        clusterNetworkFeeDetails({ ...sourceNetworkFee, ...confidentialReview.sourceEvmFee }) ??
        gasFeeDetails
    }
  } else if (source && swapFeeControls(source.family).gasStation) {
    const { symbol, decimals } = source.networkFeeAsset.metadata
    const wallet = {
      chainId: source.chain.chain.id,
      family: source.family,
      sourceDomain: publicSwap.sourceMode === 'private' ? 'private' : 'public',
      assetKind: source.asset.asset.kind,
      sourceAddress: source.refundAddress,
      nativeAvailableRaw: source.networkFeeAsset.balance.availableRaw,
      nativeSymbol: symbol,
      nativeDecimals: decimals
    }
    if (viewStep === 'input') {
      prefetchTransaction = {
        ...wallet,
        intentKey: quoteHandle ?? quoteKey ?? 'swap-input',
        amountRaw: review?.amountIn ?? publicSwap.walletAmountRaw,
        action: source.family === 'near' && quoteHandle ? { kind: 'rhea-swap', quoteHandle } : null
      }
    } else if (viewStep === 'review' && review && !publicSwap.nearDirectExchange) {
      const deposit = preparedTransfer && getQuoteDepositReviewFee(preparedTransfer)
      const batch =
        signingReview?.kind === 'batch' || signingReview?.kind === 'exchange'
          ? signingReview.review
          : null
      const raw = batch
        ? nearSwapWalletFeeRaw(batch)
        : deposit
          ? rheaEvmPreparedMaximumFeeWei(deposit.amountRaw, pendingApproval)
          : null
      if (raw) {
        transaction = {
          ...wallet,
          intentKey: review.quoteHandle,
          amountRaw: review.amountIn,
          action: batch ? { kind: 'rhea-swap', quoteHandle: batch.quoteHandle } : null,
          nativePrincipalRaw: deposit?.principalRaw
        }
        fee = {
          raw,
          symbol,
          decimals,
          details: controls.details ?? gasFeeDetails,
          standardFeeAmountRaw: standard ?? raw,
          l1FeeWei:
            gasFeeDetails && 'l1FeeWei' in gasFeeDetails ? gasFeeDetails.l1FeeWei : undefined
        }
      }
    }
  }
  return {
    feeRef,
    prefetchTransaction,
    transaction,
    fee,
    feeState: transaction ? feeState : null,
    setFeeState,
    loadTierPreviews
  }
}
