import { useEffect, useMemo, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { isFundingSource } from '@/core/zcash/address'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import { parseEvmFeeSelection } from '@/infrastructure/chains/evm'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatChainName } from '@/lib/format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import {
  buildPublicPrivateSendPath,
  parsePublicPrivateSwapRoute,
  readPublicPrivacySwapType
} from '@/services/confidential/public-private-send-preview'
import { swapApprovalContinuationClient } from '@/services/swap/swap-approval-continuation-client'
import { resolveSwapSourceExecutionTarget } from '@/services/swap/swap-page-model'
import { nearGasStationPreviewFundingAmount } from '@/popup/pages/gas-station/gas-panel'
import { usePublicSendFee, usePublicSendGasBalance } from './use-public-send-fee'
import { usePublicSendRecipient } from './use-public-send-recipient'
import { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'

function readCarriedPrivacySendState(state: unknown): {
  readonly gasPayer: 'token' | 'station' | null
  readonly feeSelection: EvmFeeSelection | null
} {
  if (!state || typeof state !== 'object') return { gasPayer: null, feeSelection: null }
  const record = state as { gasPayer?: unknown; feeSelection?: unknown }
  const gasPayer =
    record.gasPayer === 'token' || record.gasPayer === 'station' ? record.gasPayer : null
  if (record.feeSelection === undefined) return { gasPayer, feeSelection: null }
  try {
    return { gasPayer, feeSelection: parseEvmFeeSelection(record.feeSelection) }
  } catch {
    return { gasPayer, feeSelection: null }
  }
}

export function usePublicPrivacySend() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const location = useLocation()
  const { navigate } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const carried = useMemo(() => readCarriedPrivacySendState(location.state), [location.state])
  const { activeAccount } = useActiveAccountNetworks({ retryOnError: true })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const resumeApprovalId = params.get('resumeApproval')
  const autoReviewRequested = params.get('review') === '1' && !resumeApprovalId
  const [quoteBlocked, setQuoteBlocked] = useState(true)
  const sourceAssetId = params.get('source')
  const route =
    effective?.walletId && effective.accountId && sourceAssetId
      ? parsePublicPrivateSwapRoute(params, {
          walletId: effective.walletId,
          accountId: effective.accountId,
          network: currentNetwork,
          assetId: sourceAssetId
        })
      : null
  const swapType = readPublicPrivacySwapType(params)

  useEffect(() => {
    if (!resumeApprovalId || params.get('publicPrivacySend') === '1') return
    let cancelled = false
    void swapApprovalContinuationClient.get(resumeApprovalId).then(record => {
      if (cancelled || !record || record.purpose !== 'public-private-send') return
      const path = buildPublicPrivateSendPath({
        assetId: record.sourceAssetId,
        recipient: record.recipientAddress,
        amount: record.amountIn,
        walletId: record.walletId,
        accountId: record.accountId,
        network: record.network
      })
      const next = new URL(path, 'https://wallet.invalid')
      next.searchParams.delete('review')
      next.searchParams.set('resumeApproval', record.transactionId)
      navigate(`${next.pathname}${next.search}`, { replace: true })
    })
    return () => {
      cancelled = true
    }
  }, [navigate, params, resumeApprovalId])

  const fundingSource =
    route && 'fundingSource' in route && isFundingSource(route.fundingSource)
      ? route.fundingSource
      : undefined
  const sourceAddress =
    route && 'sourceAddress' in route && typeof route.sourceAddress === 'string'
      ? route.sourceAddress
      : undefined
  const config = useMemo(
    () => ({
      purpose: 'public-private-send' as const,
      sourceMode: 'main' as const,
      destinationMode: 'private' as const,
      sourceAssetId,
      destinationAssetId: sourceAssetId,
      destinationChain: null,
      destinationMatch: 'public-private-send' as const,
      recipient: route?.recipient ?? params.get('recipient') ?? '',
      amount: route?.amount ?? params.get('amount') ?? '',
      autoReview: autoReviewRequested && !quoteBlocked,
      quoteBlocked,
      maximum: params.get('maximum') === '1',
      customRecipient: true,
      fundingSource,
      sourceAddress,
      swapType: swapType === 'EXACT_INPUT' || swapType === 'EXACT_OUTPUT' ? swapType : undefined,
      confidentiality: 'basic' as const,
      publicPrivacySend: true,
      privateTransfer: true,
      originPath: params.get('originPath'),
      resultActionName: 'Send',
      allowCombinedApproval: false,
      resumeApproval: Boolean(resumeApprovalId),
      allowGasStation: true,
      initialGasPayer: carried.gasPayer,
      initialFeeSelection: carried.feeSelection
    }),
    [
      autoReviewRequested,
      carried.feeSelection,
      carried.gasPayer,
      fundingSource,
      params,
      quoteBlocked,
      resumeApprovalId,
      route,
      sourceAddress,
      sourceAssetId,
      swapType
    ]
  )
  const flow = useLockedQuoteFlow(config, Boolean(route) || Boolean(resumeApprovalId))
  const {
    amountIn,
    tokenIn,
    tokenOut,
    quote,
    quoteKey,
    review,
    preparedTransfer,
    signingReview,
    recipientAddress,
    amountOut,
    quoteError,
    canGetQuote: storeCanGetQuote,
    refundAddress,
    pendingApproval
  } = flow.state
  const { formFee, feeTier, formFeeEdit, selectFormFee, sourceNetworkFee, formAppFee } =
    usePublicSendFee(flow, route ? 'public-private-send' : null, 'basic', carried.feeSelection)
  const previewFormNearFundingAmount =
    formFee.near && flow.walletOwnedSource?.family === 'near'
      ? nearGasStationPreviewFundingAmount({
          nativeBalance: flow.walletOwnedSource.networkFeeAsset.balance.availableRaw,
          nativePrincipal:
            flow.walletOwnedSource.asset.asset.kind === 'native' ? (review?.amountIn ?? '0') : '0',
          maximumNetworkFee: formFee.near.maximumNetworkFee,
          storageReserve: formFee.near.storageReserve,
          attachedDeposits: formFee.near.attachedDeposits
        })
      : null
  const stationFeeAmountRaw =
    flow.walletOwnedSource?.family === 'near'
      ? (previewFormNearFundingAmount ??
        (signingReview?.kind === 'batch' ? signingReview.review.networkFeeYocto : null))
      : (formFee.evm?.amountRaw ??
        (preparedTransfer?.family === 'evm' &&
        preparedTransfer.review.review.summary.schema === 'evm.transaction.v1'
          ? preparedTransfer.review.review.summary.fields.maximumFeeWei
          : null))
  const { stationFee, gasBalanceNotice } = usePublicSendGasBalance(
    flow,
    formFee.loading,
    stationFeeAmountRaw,
    formFee.evm?.feeEstimate.l1FeeWei ?? null
  )
  const formFeePending =
    Boolean(quote) &&
    quoteKey === (flow.liveQuoteRequest?.key ?? null) &&
    (formFee.loading ||
      Boolean(formFee.error) ||
      (formFee.required && !formFee.ready) ||
      !formFee.review)
  const nextQuoteBlocked =
    Boolean(gasBalanceNotice) || Boolean(formFee.error) || formFee.loading || formFeePending
  useEffect(() => {
    setQuoteBlocked(nextQuoteBlocked)
  }, [nextQuoteBlocked])
  const canGetQuote = storeCanGetQuote && !nextQuoteBlocked
  const inputQuoteError = gasBalanceNotice ?? formFee.error ?? quoteError
  const sourceAccountName = activeAccount?.accountDisplayName
  const sourceTransferDetails = flow.walletOwnedSource
    ? {
        network: flow.walletOwnedSource.chain.chain.displayName,
        chainIcon: resolveChainIconAlias(
          flow.walletOwnedSource.chain.chain.family,
          flow.walletOwnedSource.chain.chain.displayName,
          flow.walletOwnedSource.chain.chain.id
        ),
        sender: flow.walletOwnedSource.refundAddress || refundAddress,
        executionTarget:
          review && tokenIn
            ? resolveSwapSourceExecutionTarget({
                review,
                prepared: preparedTransfer,
                tokenIn,
                approvalPending: Boolean(pendingApproval)
              })
            : null
      }
    : null
  const destinationDetails = tokenOut
    ? { network: formatChainName(tokenOut.blockchain) }
    : undefined
  const approvalDetails =
    pendingApproval && tokenIn
      ? {
          spender: pendingApproval.approval.spender,
          amount: formatBaseUnitAmount(pendingApproval.approval.amountRaw, tokenIn.decimals),
          symbol: tokenIn.symbol
        }
      : undefined
  const inputSourceBadge = flow.swap.isZecSource ? fundingSource : ('Public' as const)
  const reviewedAmountIn =
    review && tokenIn ? formatBaseUnitDecimalAmount(review.amountIn, tokenIn.decimals) : amountIn
  const reviewedAmountOut =
    review && tokenOut
      ? formatBaseUnitDecimalAmount(review.estimatedOut, tokenOut.decimals)
      : amountOut
  const appFee =
    review?.appFeeBps && review.amountIn
      ? { sourceAmountRaw: review.amountIn, bps: review.appFeeBps }
      : undefined
  const { recipientNetworkSupported, selectRecipient } = usePublicSendRecipient(
    flow,
    JSON.stringify([walletId, accountId])
  )
  const maxDisabled = !recipientAddress || flow.maximum.selectableAmount === null
  const maxDisabledReason =
    flow.walletOwnedSource && BigInt(flow.walletOwnedSource.asset.balance.availableRaw) === 0n
      ? t('swap.noBalance')
      : !recipientAddress
        ? t('swap.maxAddress')
        : t('swap.maxUnavailable')

  const returnToSend = () => {
    if (!sourceAssetId) {
      navigate('/send', { replace: true })
      return
    }
    const query = new URLSearchParams({
      assetId: sourceAssetId,
      sourceMode: 'main',
      recipient: route?.recipient ?? '',
      amount: amountIn || route?.amount || '',
      sendPrivately: '1',
      sourceWalletId: effective?.walletId ?? '',
      sourceAccountId: effective?.accountId ?? '',
      sourceNetwork: currentNetwork
    })
    if (params.get('maximum') === '1') query.set('maximum', '1')
    if (swapType === 'EXACT_INPUT' || swapType === 'EXACT_OUTPUT') query.set('swapType', swapType)
    if (fundingSource) {
      query.set('provider', 'zcash-shield')
      query.set('from', fundingSource)
      query.set('fundingSource', fundingSource)
      if (sourceAddress) query.set('sourceAddress', sourceAddress)
    }
    navigate(`/send?${query.toString()}`, { replace: true })
  }

  return {
    params,
    route,
    effective,
    resumeApprovalId,
    flow,
    returnToSend,
    waitingForResumeRewrite: params.get('publicPrivacySend') !== '1' && Boolean(resumeApprovalId),
    invalidRoute: !route && params.get('publicPrivacySend') === '1' && Boolean(effective),
    walletId,
    accountId,
    currentNetwork,
    feeTier,
    formFee,
    formFeeEdit,
    selectFormFee,
    sourceNetworkFee,
    previewFormNearFundingAmount,
    stationFee,
    gasBalanceNotice,
    canGetQuote,
    quoteBlocked: nextQuoteBlocked,
    inputQuoteError,
    formAppFee,
    sourceAccountName,
    sourceTransferDetails,
    destinationDetails,
    approvalDetails,
    inputSourceBadge,
    reviewedAmountIn,
    reviewedAmountOut,
    appFee,
    recipientNetworkSupported,
    selectRecipient,
    maxDisabled,
    maxDisabledReason,
    review
  }
}
