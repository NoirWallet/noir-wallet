import { useRef, useState } from 'react'
import { useNetworkFeePayerReset } from '@/popup/pages/gas-station/gas-panel'
import type {
  NetworkFeeHandle,
  NetworkFeeState,
  NetworkFeeTransaction,
  NetworkFeeQuote
} from '@/popup/pages/gas-station/gas-panel'
import { swapFeeControls } from '@/services/swap/swap-fee-workflow'
import { clusterNetworkFeeDetails } from '@/services/shield/funding/client'
import { getQuoteDepositReviewFee } from '@/services/swap/quote-deposit-transfer-client'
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
  const gasFeeDetails = useSwapWorkflowState(state => state.gasFeeDetails)
  const standard = useSwapWorkflowState(state => state.gasDisplayTierFeeWei?.standard)
  const feeRef = useRef<NetworkFeeHandle>(null)
  const [feeState, setFeeState] = useState<NetworkFeeState | null>(null)
  useNetworkFeePayerReset(setFeeState, viewStep !== 'input')
  const source = publicSwap?.walletOwnedSource
  const draft = privateSwap?.confidential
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
      fee = {
        raw,
        symbol,
        decimals,
        details: gasFeeDetails,
        standardFeeAmountRaw: standard ?? raw,
        l1FeeWei: gasFeeDetails && 'l1FeeWei' in gasFeeDetails ? gasFeeDetails.l1FeeWei : undefined
      }
    }
  }
  return { feeRef, transaction, fee, feeState: transaction ? feeState : null, setFeeState }
}
