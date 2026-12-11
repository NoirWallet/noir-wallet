import type { DepositWithdrawCatalog } from './use-deposit-withdraw-catalog'
import type { DepositWithdrawSelection } from './use-deposit-withdraw-selection'
import type { DepositWithdrawSession } from './use-deposit-withdraw-session'
import {
  buildCrossChainPrivateWithdrawReviewPath,
  buildNearPrivateDepositReviewPath,
  buildNearPrivateWithdrawReviewPath,
  buildPrivateDepositReviewPath
} from '@/popup/services/private-balance-transfer'
import { buildMoveToMainEvmPath } from '@/popup/services/evm-send-validation'
import {
  clusterTransferEstimate,
  estimateDirectTransfer,
  formatTransferQuoteMinimumError
} from '@/popup/services/balance-transfer-estimate'
import { confidentialFundingClient } from '@/popup/pages/shield/client/confidential-funding-client'
import { formatSymbol } from '@/lib/format'
import { getSwapQuoteFailureMessage } from '@/services/swap/providers/rhea/quote-errors'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { useBalanceTransferEstimate } from '@/popup/hooks/useBalanceTransferEstimate'
import { useEffect, useMemo } from 'react'

export function useDepositWithdrawQuote(
  session: DepositWithdrawSession,
  catalogState: DepositWithdrawCatalog,
  selection: DepositWithdrawSelection
) {
  const {
    selected,
    currentAmount,
    crossChainPrivateTransfer,
    targetAddress,
    source,
    routeKey,
    slippageBps,
    retry,
    draftScope,
    scopeKey,
    clusterPair,
    blockIntentWithdraw,
    eligible,
    preparedShield,
    methodAvailable,
    quoteMode,
    privateTransferDestination,
    nativeFeeAsset,
    managedAsset,
    clusterAvailable,
    buildClusterPreviewRequest,
    preparingShield,
    evmMoveFee,
    nearDirectNative,
    setNearDirectHold,
    nearDirectHoldKey,
    clusterSelected,
    maxSelected,
    nearMove,
    amountError,
    confidentialRouteError,
    fundingRoute,
    shieldAmountState,
    amountState,
    tokenFeeBalanceError,
    userPickedMethod,
    method,
    setMethod,
    supportedPair,
    routeState,
    direction,
    publicRaw,
    privateRaw,
    amount,
    nearDirectHoldRaw,
    from,
    destination,
    effective,
    fundingReady,
    shieldSourceRaw,
    scopeStillCurrent,
    fixedSide,
    to,
    walletMode,
    nearPublicPrivate,
    nearDepositDestination,
    navigate,
    mainAddress,
    maxDisabled,
    maximumRaw,
    setSelectedAssetId,
    setMaxSelected,
    setAmount,
    maxAmount
  } = { ...session, ...catalogState, ...selection }
  const estimateAmountRaw = useMemo(() => {
    if (!selected || currentAmount.length === 0 || currentAmount === '.') return null
    try {
      const raw = parseDisplayUnitAmount(currentAmount, selected.asset.metadata.decimals)
      return BigInt(raw) > 0n ? raw : null
    } catch {
      return null
    }
  }, [selected, currentAmount])
  const directRecipient = crossChainPrivateTransfer ? targetAddress : source?.recipient
  const methodEstimateKey = `${routeKey}:${estimateAmountRaw ?? ''}:${source?.sender}:${directRecipient}:${source?.executionMode}:${slippageBps}:${retry}`
  const canEstimateMethods = Boolean(
    draftScope === scopeKey &&
    (clusterPair || crossChainPrivateTransfer) &&
    selected &&
    eligible &&
    source &&
    estimateAmountRaw &&
    !preparedShield
  )
  const directEstimate = useBalanceTransferEstimate({
    enabled: canEstimateMethods && methodAvailable,
    requestKey: `${methodEstimateKey}:${quoteMode}`,
    estimate: signal =>
      estimateDirectTransfer({
        asset: selected!.asset,
        chain: selected!.chain,
        ...(crossChainPrivateTransfer
          ? { destinationAsset: privateTransferDestination!.asset }
          : {}),
        nativeFeeAsset: nativeFeeAsset ?? null,
        amountRaw: estimateAmountRaw!,
        sender: source!.sender,
        recipient: directRecipient!,
        executionMode: source!.executionMode,
        slippageBps,
        quoteMode,
        signal
      })
  })
  const clusterEstimateKey = `${methodEstimateKey}:${managedAsset?.protocolAssetId ?? ''}`
  const clusterEstimate = useBalanceTransferEstimate({
    enabled: canEstimateMethods && clusterAvailable,
    requestKey: clusterEstimateKey,
    estimate: async signal => {
      const preview = await confidentialFundingClient.preview(
        buildClusterPreviewRequest(estimateAmountRaw!)
      )
      signal.throwIfAborted()
      return clusterTransferEstimate(estimateAmountRaw!, preview)
    }
  })
  const clusterQuoted = Boolean(canEstimateMethods && managedAsset && clusterEstimate.value)
  const clusterNetworkFee = useBalanceTransferEstimate({
    enabled:
      clusterQuoted &&
      Boolean(estimateAmountRaw) &&
      !preparingShield &&
      (selected?.chain.chain.family === 'evm' || selected?.chain.chain.family === 'near'),
    requestKey: `${clusterEstimateKey}:${
      selected?.chain.chain.family === 'evm' ? JSON.stringify(evmMoveFee) : 'near'
    }`,
    estimate: () => {
      const request = buildClusterPreviewRequest(estimateAmountRaw!)
      return confidentialFundingClient.previewClusterNetworkFee(
        selected?.chain.chain.family === 'evm' ? { ...request, feeSelection: evmMoveFee } : request
      )
    }
  }).value
  const clusterEstimateWithFee =
    clusterEstimate.value && clusterNetworkFee
      ? { ...clusterEstimate.value, sourceNetworkFee: clusterNetworkFee }
      : clusterEstimate.value
  const directQuoted = Boolean(canEstimateMethods && methodAvailable && directEstimate.value)
  useEffect(() => {
    const raw = directEstimate.value?.nativeHoldRaw
    if (!nearDirectNative || !raw || !/^(?:0|[1-9][0-9]*)$/.test(raw)) return
    setNearDirectHold(current =>
      current?.key === nearDirectHoldKey && current.raw === raw
        ? current
        : { key: nearDirectHoldKey, raw }
    )
  }, [directEstimate.value, nearDirectHoldKey, nearDirectNative])
  const selectedEstimate = clusterSelected ? clusterEstimate : directEstimate
  const maxLoading = maxSelected && selectedEstimate.loading
  const clusterUnavailable =
    !clusterAvailable || Boolean(clusterEstimate.error) || blockIntentWithdraw
  const directUnavailable =
    directEstimate.errorMessage === 'Move route unavailable' ||
    getSwapQuoteFailureMessage(directEstimate.errorMessage) === 'no route'
  const quoteMinimumError = useMemo(() => {
    if (!selected) return null
    const message = selectedEstimate.errorMessage
    return message
      ? formatTransferQuoteMinimumError(
          message,
          selected.asset.metadata.decimals,
          formatSymbol(selected.asset.metadata.symbol)
        )
      : null
  }, [selected, selectedEstimate.errorMessage])
  const clusterMinimumError =
    selected && clusterEstimate.errorMessage
      ? formatTransferQuoteMinimumError(
          clusterEstimate.errorMessage,
          selected.asset.metadata.decimals,
          formatSymbol(selected.asset.metadata.symbol)
        )
      : null
  const showGenericEstimateError =
    (clusterPair || crossChainPrivateTransfer) &&
    selectedEstimate.error &&
    !quoteMinimumError &&
    !clusterEstimate.loading &&
    !directEstimate.loading
  const transferError =
    (nearMove && !nearMove.ok ? nearMove.error : null) ??
    amountError ??
    quoteMinimumError ??
    confidentialRouteError ??
    ((fundingRoute ? shieldAmountState?.amountRaw : amountState?.amountRaw)
      ? tokenFeeBalanceError
      : null)
  useEffect(() => {
    if (
      !clusterPair ||
      !clusterAvailable ||
      clusterUnavailable ||
      userPickedMethod.current ||
      method === 'cluster'
    )
      return
    setMethod('cluster')
  }, [clusterPair, clusterAvailable, clusterUnavailable, method])
  useEffect(() => {
    if (blockIntentWithdraw && method === 'cluster') setMethod('directly')
  }, [blockIntentWithdraw, method])
  useEffect(() => {
    if (selected?.chain.chain.family === 'near') return
    if (method === 'cluster' && clusterUnavailable && methodAvailable) {
      userPickedMethod.current = clusterEstimate.error
      setMethod('directly')
    } else if (method === 'directly' && directUnavailable && clusterQuoted) {
      userPickedMethod.current = false
      setMethod('cluster')
    }
  }, [
    selected?.chain.chain.family,
    method,
    clusterUnavailable,
    directUnavailable,
    clusterQuoted,
    methodAvailable,
    clusterEstimate.error
  ])
  const canReview = Boolean(
    draftScope === scopeKey &&
    selected &&
    eligible &&
    supportedPair &&
    routeState === 'supported' &&
    (!clusterPair || (method === 'directly' && directQuoted)) &&
    (!crossChainPrivateTransfer || directQuoted) &&
    !tokenFeeBalanceError &&
    (direction === 'main-to-private' ? publicRaw !== null : privateRaw !== null) &&
    (!maxSelected || amount === currentAmount) &&
    !(nearDirectNative && maxSelected && nearDirectHoldRaw === null) &&
    amountState?.amountRaw
  )
  const canReviewShield = Boolean(
    draftScope === scopeKey &&
    fundingRoute &&
    (!clusterSelected || clusterQuoted) &&
    selected &&
    eligible &&
    managedAsset &&
    (from !== 'shield' || (destination && targetAddress)) &&
    effective &&
    fundingReady &&
    shieldSourceRaw !== null &&
    !tokenFeeBalanceError &&
    (!maxSelected || amount === currentAmount) &&
    shieldAmountState?.amountRaw
  )
  const review = () => {
    if (!canReview || !selected || !effective || !scopeStillCurrent()) return
    const activityDomain = fixedSide === 'to' ? to : fixedSide === 'from' ? from : walletMode
    if (nearPublicPrivate && !nearDepositDestination) {
      if (direction === 'private-to-main' && method === 'directly' && nearMove?.ok) {
        navigate(
          buildNearPrivateWithdrawReviewPath({
            sourceAssetId: selected.asset.asset.id,
            destinationAssetId: selected.asset.asset.id,
            recipient: nearMove.recipient,
            peaAccountId: nearMove.peaAccountId,
            amount: currentAmount,
            maximum: maxSelected
          }),
          { state: { activityDomain } }
        )
      }
      return
    }
    if (!mainAddress) return
    navigate(
      direction === 'main-to-private'
        ? nearDepositDestination
          ? buildNearPrivateDepositReviewPath({
              sourceAssetId: selected.asset.asset.id,
              destinationAssetId: nearDepositDestination.asset.asset.id,
              amount: currentAmount,
              maximum: maxSelected
            })
          : buildPrivateDepositReviewPath({
              sourceAssetId: selected.asset.asset.id,
              destinationAssetId: privateTransferDestination!.asset.asset.id,
              amount: currentAmount,
              maximum: maxSelected
            })
        : crossChainPrivateTransfer
          ? buildCrossChainPrivateWithdrawReviewPath({
              sourceAssetId: selected.asset.asset.id,
              destinationAssetId: privateTransferDestination!.asset.asset.id,
              walletId: effective.walletId,
              accountId: effective.accountId,
              amount: currentAmount,
              maximum: maxSelected
            })
          : buildMoveToMainEvmPath({
              assetId: selected.asset.asset.id,
              mainAddress,
              amount: currentAmount,
              maximum: maxSelected
            }),
      { state: { activityDomain } }
    )
  }
  const handleMax = () => {
    if (!selected || maxDisabled || maximumRaw === '0' || maxLoading) return
    setSelectedAssetId(selected.asset.asset.id)
    setMaxSelected(true)
    setAmount(maxAmount)
  }
  return {
    estimateAmountRaw,
    directRecipient,
    methodEstimateKey,
    canEstimateMethods,
    directEstimate,
    clusterEstimateKey,
    clusterEstimate,
    clusterQuoted,
    clusterNetworkFee,
    clusterEstimateWithFee,
    directQuoted,
    selectedEstimate,
    maxLoading,
    clusterUnavailable,
    directUnavailable,
    quoteMinimumError,
    clusterMinimumError,
    showGenericEstimateError,
    transferError,
    canReview,
    canReviewShield,
    review,
    handleMax
  }
}

export type DepositWithdrawQuote = ReturnType<typeof useDepositWithdrawQuote>
