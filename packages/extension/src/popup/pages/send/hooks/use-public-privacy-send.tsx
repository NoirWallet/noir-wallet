import { useEffect, useMemo } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import { readTransferFeeState } from '@/popup/pages/transactions/locked-page/route'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatChainName } from '@/lib/format'
import {
  buildPublicPrivateSendPath,
  parsePublicPrivateSwapRoute,
  readPublicPrivacySwapType
} from '@/services/workflows/send-privately'
import { swapApprovalContinuationClient } from '@/services/swap/swap-approval-continuation-client'
import { getSwapTransferDetails } from '@/services/swap/swap-page-model'
import { publicSendFees } from '@/services/swap/swap-fee-workflow'
import { usePublicSendFee, usePublicSendGasBalance } from './use-public-send-fee'
import { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'

export function usePublicPrivacySend() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const location = useLocation()
  const { navigate } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const carried = useMemo(() => readTransferFeeState(location.state), [location.state])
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

  const fundingSource = route?.fundingSource
  const sourceAddress = route?.sourceAddress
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
      autoReview: autoReviewRequested,
      maximum: params.get('maximum') === '1',
      customRecipient: true,
      fundingSource,
      sourceAddress,
      swapType: swapType === 'EXACT_INPUT' || swapType === 'EXACT_OUTPUT' ? swapType : undefined,
      confidentiality: 'basic' as const,
      publicPrivacySend: true,
      privateTransfer: true,
      originPath: params.get('originPath'),
      resultActionName: 'Transfer',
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
    review,
    preparedTransfer,
    signingReview,
    recipientAddress,
    amountOut,
    quoteError,
    canGetQuote
  } = flow.state
  const { feeTier, setFeeTier, sourceNetworkFee, formAppFee } = usePublicSendFee(
    flow,
    carried.feeSelection
  )
  const fees = publicSendFees({
    source: flow.walletOwnedSource,
    preview: null,
    prepared: preparedTransfer,
    signing: signingReview,
    tier: feeTier
  })
  const { stationFee, gasBalanceNotice } = usePublicSendGasBalance(
    flow,
    flow.state.preparing,
    fees.amountRaw,
    fees.gas?.feeEstimate.l1FeeWei ?? null
  )
  const sourceAccountName = activeAccount?.accountDisplayName
  const { sourceTransferDetails, approvalDetails } = getSwapTransferDetails(
    flow.walletOwnedSource,
    flow.state
  )
  const destinationDetails = tokenOut
    ? { network: formatChainName(tokenOut.blockchain) }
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
  const maxDisabled = !recipientAddress || flow.maximum.selectableAmount === null
  const maxDisabledReason =
    flow.walletOwnedSource && BigInt(flow.walletOwnedSource.asset.balance.availableRaw) === 0n
      ? t('swap.noBalance')
      : !recipientAddress
        ? t('swap.maxAddress')
        : t('swap.maxUnavailable')

  const returnToSend = () => {
    if (flow.state.sending) return
    flow.returnToInput()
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
    setFeeTier,
    sourceNetworkFee,
    fees,
    stationFee,
    gasBalanceNotice,
    canGetQuote,
    inputQuoteError: quoteError,
    formAppFee,
    sourceAccountName,
    sourceTransferDetails,
    destinationDetails,
    approvalDetails,
    inputSourceBadge,
    reviewedAmountIn,
    reviewedAmountOut,
    appFee,
    maxDisabled,
    maxDisabledReason,
    review
  }
}
