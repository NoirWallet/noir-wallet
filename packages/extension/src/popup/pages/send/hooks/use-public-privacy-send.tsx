import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { useSwapFormNetworkFee } from '@/popup/hooks/useSwapFormNetworkFee'
import { getNetworkExecutionCapabilities } from '@/services/account/account-networks-client'
import { isFundingSource, isZcashPaymentAddress } from '@/core/zcash/address'
import { isZecToken } from '@/services/swap/intents/intents-api'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import { parseEvmFeeSelection } from '@/infrastructure/chains/evm'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatChainName } from '@/lib/format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { isRheaSwapQuoteFresh } from '@/services/swap/rhea/rhea-swap-quote-validity'
import { quotedDebitRaw } from '@/services/confidential/near-confidential-send'
import { getInitialProductChainDefinitions } from '@/core/chains/registry/product-chain-definitions'
import {
  buildPublicPrivateSendPath,
  parsePublicPrivateSwapRoute,
  readPublicPrivacySwapType
} from '@/services/confidential/public-private-send-preview'
import { swapApprovalContinuationClient } from '@/services/swap/swap-approval-continuation-client'
import {
  getNearBatchNetworkFee,
  getPreparedSwapNetworkFee,
  resolveSwapRecipientChainId,
  resolveSwapSourceExecutionTarget
} from '@/services/swap/swap-page-model'
import { previewFeeZats, selectDepositFee } from '@/core/zcash/fee-policy'
import { ZEC_DECIMALS } from '@/config/wallet'
import { openModal } from '@/popup/provider/ModalManager'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import {
  nearGasStationPreviewFundingAmount,
  resolveGasPayerBalanceNotice,
  swapFormStationPaysGas,
  useGasStationFormFeeBalance
} from '@/popup/pages/gas-station/gas-panel'
import { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'
import { useLockedQuoteStore } from '@/popup/pages/transactions/locked-page/store'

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
  const savedFeeTier = useSettingsStore(state => state.feeTier) ?? DEFAULT_NETWORK_FEE_TIER
  const setSavedFeeTier = useSettingsStore(state => state.setFeeTier)
  const carried = useMemo(() => readCarriedPrivacySendState(location.state), [location.state])
  const [feeTier, setFeeTier] = useState<NetworkFeeTier>(
    carried.feeSelection?.kind === 'tier' ? carried.feeSelection.tier : savedFeeTier
  )
  const [formFeeEdit, setFormFeeEdit] = useState<Readonly<{
    approval: boolean
    selection: EvmFeeSelection
  }> | null>(
    carried.feeSelection && carried.feeSelection.kind !== 'tier'
      ? { approval: false, selection: carried.feeSelection }
      : null
  )
  const { activeAccount } = useActiveAccountNetworks({ retryOnError: true })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const portfolio = usePortfolioSnapshot(walletId, accountId).model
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
  const amountIn = useLockedQuoteStore(state => state.amountIn)
  const tokenIn = useLockedQuoteStore(state => state.tokenIn)
  const tokenOut = useLockedQuoteStore(state => state.tokenOut)
  const quote = useLockedQuoteStore(state => state.quote)
  const quoteKey = useLockedQuoteStore(state => state.quoteKey)
  const review = useLockedQuoteStore(state => state.review)
  const preparedTransfer = useLockedQuoteStore(state => state.preparedTransfer)
  const signingReview = useLockedQuoteStore(state => state.signingReview)
  const recipientAddress = useLockedQuoteStore(state => state.recipientAddress)
  const amountOut = useLockedQuoteStore(state => state.amountOut)
  const viewStep = useLockedQuoteStore(state => state.viewStep)
  const quoteError = useLockedQuoteStore(state => state.quoteError)
  const storeCanGetQuote = useLockedQuoteStore(state => state.canGetQuote)
  const refundAddress = useLockedQuoteStore(state => state.refundAddress)
  const pendingApproval = useLockedQuoteStore(state => state.pendingApproval)
  const sourceCapabilities = getNetworkExecutionCapabilities(
    activeAccount,
    flow.walletOwnedSource?.chain.chain.id,
    'main',
    currentNetwork
  )
  const selectFormFee = (selection: EvmFeeSelection) => {
    if (selection.kind === 'tier') {
      setFeeTier(selection.tier)
      setFormFeeEdit(null)
      if (selection.tier !== 'low') setSavedFeeTier(selection.tier)
    } else {
      setFormFeeEdit({
        approval: Boolean(useLockedQuoteStore.getState().pendingApproval),
        selection
      })
    }
  }
  const formFee = useSwapFormNetworkFee({
    purpose: route ? 'public-private-send' : null,
    quote,
    quoteKey,
    liveQuoteKey: flow.liveQuoteRequest?.key ?? null,
    swapType: flow.liveQuoteRequest?.request.swapType,
    requestedAmount: flow.liveQuoteRequest?.amount,
    tokenIn,
    tokenOut,
    portfolio,
    walletOwnedSource: flow.walletOwnedSource,
    isZecSource: flow.swap.isZecSource,
    executionMode: 'main',
    feeTier,
    customFee: formFeeEdit,
    stationPaysGas: swapFormStationPaysGas({
      supported: flow.gasStationSupported,
      payer: flow.gas.payer
    }),
    gasStationCatalogLoading: flow.gasStationCatalogLoading,
    capabilities: sourceCapabilities,
    confidentiality: 'basic',
    setDepositAddress: address => {
      flow.swap.setDepositAddress(address)
    }
  })
  const formSourceNetworkFee = flow.swap.isZecSource
    ? (() => {
        const selected = selectDepositFee(flow.feeEstimate, savedFeeTier)
        const feeZats =
          selected.feeZats ??
          previewFeeZats(savedFeeTier, flow.feeEstimate.feeByTier[savedFeeTier] ?? null)
        return {
          amount: formatBaseUnitDecimalAmount(String(feeZats), ZEC_DECIMALS),
          symbol: 'ZEC'
        }
      })()
    : formFee.evm
      ? { amount: formFee.evm.amount, symbol: formFee.evm.symbol }
      : formFee.near
        ? { amount: formFee.near.amount, symbol: formFee.near.symbol }
        : formFee.bitcoin
          ? { amount: formFee.bitcoin.amount, symbol: formFee.bitcoin.symbol }
          : null
  const preparedNetworkFee = getPreparedSwapNetworkFee(preparedTransfer)
  const nearSigningReview =
    signingReview?.kind === 'batch' || signingReview?.kind === 'exchange' ? signingReview : null
  const nearBatchNetworkFee =
    nearSigningReview && flow.walletOwnedSource
      ? getNearBatchNetworkFee(nearSigningReview.review.networkFeeYocto, {
          decimals: flow.walletOwnedSource.networkFeeAsset.metadata.decimals,
          symbol: flow.walletOwnedSource.networkFeeAsset.metadata.symbol
        })
      : null
  const sourceNetworkFee =
    viewStep === 'review'
      ? (preparedNetworkFee ?? nearBatchNetworkFee ?? formSourceNetworkFee)
      : formSourceNetworkFee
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
  const stationFee = useGasStationFormFeeBalance({
    enabled: flow.gasStationSupported && Boolean(stationFeeAmountRaw),
    walletId,
    networkMode: currentNetwork,
    chainId: flow.walletOwnedSource?.chain.chain.id ?? '',
    feeAmountRaw: stationFeeAmountRaw,
    nativeDecimals:
      flow.walletOwnedSource?.family === 'evm' || flow.walletOwnedSource?.family === 'near'
        ? flow.walletOwnedSource.networkFeeAsset.metadata.decimals
        : undefined,
    feeLoading: formFee.loading,
    payer: flow.gas.payer
  })
  const gasBalanceNotice =
    flow.gasStationSupported && flow.walletOwnedSource
      ? resolveGasPayerBalanceNotice(
          {
            payer: flow.gas.payer,
            nativeSymbol: flow.walletOwnedSource.networkFeeAsset.metadata.symbol,
            nativeAvailableRaw: flow.walletOwnedSource.networkFeeAsset.balance.availableRaw,
            feeRaw: stationFeeAmountRaw,
            l1FeeWei: formFee.evm?.feeEstimate.l1FeeWei ?? null,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        )
      : null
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
  const activeQuote =
    quote && quoteKey === flow.liveQuoteRequest?.key && isRheaSwapQuoteFresh(quote) ? quote : null
  const quotedSourceRaw = flow.liveQuoteRequest
    ? quotedDebitRaw(
        flow.liveQuoteRequest.request.swapType,
        flow.liveQuoteRequest.amount,
        activeQuote?.amountIn
      )
    : undefined
  const formAppFee =
    activeQuote?.appFeeBps && quotedSourceRaw
      ? { sourceAmountRaw: quotedSourceRaw, bps: activeQuote.appFeeBps }
      : undefined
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
  const recipientChainId = resolveSwapRecipientChainId(tokenOut, currentNetwork)
  const recipientNetworkSupported = Boolean(
    recipientChainId &&
    getInitialProductChainDefinitions(currentNetwork).some(chain => chain.id === recipientChainId)
  )
  const recipientContext = JSON.stringify([walletId, accountId, tokenOut?.assetId])
  const activeRecipientContext = useRef(recipientContext)
  activeRecipientContext.current = recipientContext
  const selectRecipient = useCallback(async () => {
    if (!recipientChainId || !recipientNetworkSupported) return
    const context = recipientContext
    await openModal({
      title: t('send.selectRecipient'),
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: (_resolve, close) => (
        <RecipientSelector
          chainId={recipientChainId}
          includeCurrentAccount
          includeUnavailableAccounts
          recipientExecutionMode="main"
          onSelect={address => {
            if (
              activeRecipientContext.current !== context ||
              (isZecToken(tokenOut) && !isZcashPaymentAddress(address, currentNetwork))
            ) {
              return
            }
            flow.swap.setRecipientAddress(address)
            close()
          }}
        />
      )
    })
  }, [
    currentNetwork,
    flow.swap,
    recipientChainId,
    recipientContext,
    recipientNetworkSupported,
    t,
    tokenOut
  ])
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
