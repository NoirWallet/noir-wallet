import { useRef, useState } from 'react'
import { useNetworkFeePayerReset } from '@/popup/pages/gas-station/gas-panel'
import type {
  NetworkFeeHandle,
  NetworkFeeQuote,
  NetworkFeeState,
  NetworkFeeTransaction
} from '@/popup/pages/gas-station/gas-panel'
import { reviewFeeControls, swapFeeControls } from '@/services/swap/swap-fee-workflow'
import {
  getQuoteDepositReviewFee,
  loadQuoteDepositEvmFeePreviews
} from '@/services/swap/quote-deposit-transfer-client'
import { clusterNetworkFeeDetails } from '@/services/shield/funding/client'
import { nearSwapWalletFeeRaw } from '@/services/swap/swap-page-model'
import { rheaEvmPreparedMaximumFeeWei } from '@/services/swap/swap-network-fee'
import type { usePublicIncognitoSwap } from './use-public-incognito-swap'
import type { usePrivateSwap } from './use-private-swap'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'

export function useSwapGasStationPayment(
  publicSwap: ReturnType<typeof usePublicIncognitoSwap> | null,
  privateSwap: ReturnType<typeof usePrivateSwap> | null
) {
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const confidentialRequest = useSwapWorkflowState(state => state.confidentialRequest)
  const confidentialReview = useSwapWorkflowState(state => state.confidentialReview)
  const preparedTransfer = useSwapWorkflowState(state => state.preparedTransfer)
  const signingReview = useSwapWorkflowState(state => state.signingReview)
  const review = useSwapWorkflowState(state => state.review)
  const pendingApproval = useSwapWorkflowState(state => state.pendingApproval)
  const networkFeeTier = useSwapWorkflowState(state => state.networkFeeTier)
  const gasFeeSelection = useSwapWorkflowState(state => state.gasFeeSelection)
  const feeRef = useRef<NetworkFeeHandle>(null)
  const [feeState, setFeeState] = useState<NetworkFeeState | null>(null)
  useNetworkFeePayerReset(setFeeState, viewStep !== 'input')
  const source = publicSwap?.walletOwnedSource
  const draft = privateSwap?.confidential
  const reviewedTier = gasFeeSelection?.kind === 'tier' ? gasFeeSelection.tier : networkFeeTier
  const preparedEvm = preparedTransfer?.family === 'evm' ? preparedTransfer : null
  const evmDetails = preparedEvm
    ? (reviewFeeControls(preparedEvm, reviewedTier).details ?? null)
    : null
  const loadTierPreviews =
    preparedEvm && source && swapFeeControls(source.family).customGas
      ? () => loadQuoteDepositEvmFeePreviews(preparedEvm, publicSwap.sourceMode, reviewedTier)
      : null
  let transaction: NetworkFeeTransaction | undefined
  let fee: NetworkFeeQuote | null = null
  let details: NetworkFeeQuote['details'] = evmDetails
  if (
    viewStep === 'review' &&
    draft?.from &&
    confidentialRequest &&
    confidentialReview?.sourceNetworkFee
  ) {
    const { sourceNetworkFee } = confidentialReview
    details = clusterNetworkFeeDetails({ ...sourceNetworkFee, ...confidentialReview.sourceEvmFee })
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
    fee = { ...sourceNetworkFee, details }
  } else if (
    viewStep === 'review' &&
    source &&
    review &&
    !publicSwap.nearDirectExchange &&
    swapFeeControls(source.family).gasStation
  ) {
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
    const { symbol, decimals } = source.networkFeeAsset.metadata
    if (raw) {
      transaction = {
        intentKey: review.quoteHandle,
        chainId: source.chain.chain.id,
        family: source.family,
        sourceDomain: publicSwap.sourceMode === 'private' ? 'private' : 'public',
        assetKind: source.asset.asset.kind,
        amountRaw: review.amountIn,
        action: batch ? { kind: 'rhea-swap', quoteHandle: batch.quoteHandle } : null,
        sourceAddress: source.refundAddress,
        nativeAvailableRaw: source.networkFeeAsset.balance.availableRaw,
        nativePrincipalRaw: deposit?.principalRaw,
        nativeSymbol: symbol,
        nativeDecimals: decimals
      }
      fee = { raw, symbol, decimals, details: evmDetails }
    }
  }
  return {
    feeRef,
    transaction,
    fee,
    feeState: transaction ? feeState : null,
    setFeeState,
    details,
    loadTierPreviews
  }
}
