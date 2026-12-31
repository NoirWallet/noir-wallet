import { SwapInputView } from '@/popup/pages/swap/components/swap-input-view'
import { useSwapAccount, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import { getAccountDisplayName } from '@/lib/format'
import { formatBaseUnitAmount } from '@/lib/number-format'
import type { SwapInteractions } from '@/popup/pages/swap/swap-interactions'
import { SwapFeeControl } from '@/popup/pages/swap/components/swap-fee-control'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { ZcashSyncProgress } from '@/popup/components/zcash/ZcashSyncProgress'
import { useZcashSyncReadStatus } from '@/popup/hooks/usePortfolioSnapshot'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore } from '@/store/wallet-store'
import { useNavigate } from '@/popup/provider/Router'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { useTranslation } from '@/i18n'
import { getSwapQuoteRetryLabel } from '@/services/swap/swap-quote-error-message'
import { SwapReviewView } from '@/popup/pages/swap/components/swap-review-view'
import {
  getSwapTransferDetails,
  isPreparedSwapFeeUnaffordable,
  isPreparedSwapPrincipalUnaffordable
} from '@/services/swap/swap-page-model'
import { useSettingsStore } from '@/store/settings-store'
import type { SwapReviewAccount } from '@/popup/pages/swap/components/swap-review-view'
import {
  presentSwapProvider,
  presentSwapReviewAmounts
} from '@/popup/pages/swap/utils/swap-view-model'

export function OrdinarySwapInput({
  actions,
  onAdjustSlippage
}: {
  readonly actions: SwapInteractions
  readonly onAdjustSlippage?: () => void
}) {
  const state = useSwapWorkflowState()
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const provider = presentSwapProvider(state)
  const confidential = state.domain === 'shield' && state.privatePath === 'confidential'
  const hasFundingSource = confidential || state.isZecSource || Boolean(state.refundAddress)
  const hidden = useSettingsStore(store => store.balancesHidden)
  const currentWalletId = useWalletStore(store => store.currentWalletId)
  const currentAccountId = useWalletStore(store => store.currentAccountId)
  return (
    <SwapInputView
      catalogSymbols={state.domain !== 'shield'}
      tokenIn={state.tokenIn}
      tokenOut={state.tokenOut}
      tokenInAssetId={state.displayPair?.tokenInId ?? undefined}
      tokenOutAssetId={state.displayPair?.tokenOutId ?? undefined}
      tokenInSymbol={state.displayPair?.tokenInSymbol}
      tokenOutSymbol={state.displayPair?.tokenOutSymbol}
      isZecSource={state.isZecSource}
      isZecDestination={state.isZecDestination}
      requiresRecipientAddress={false}
      canSwitchTokens={state.canSwitchTokens}
      switchingTokens={state.switchingTokens}
      reverseUnavailableReason={state.reverseUnavailableReason}
      amountIn={state.amountDraft}
      amountDecimals={state.amountDecimals}
      estimatedOut={state.amountOut}
      fromFiat={state.fromFiat}
      toFiat={state.toFiat}
      rate={state.rate}
      providerName={provider.providerName}
      routerName={state.routerName}
      providerAlternatives={state.providerAlternatives}
      providerIsBestPrice={state.providerIsBestPrice}
      showProviderCard={provider.showProviderCard}
      hideAccountDetails
      hideReceiveAddress
      addressType={state.zecDestinationType}
      destinationIsConfidential={state.destinationIsConfidential}
      destinationAddress={state.recipientAddress}
      spendableBalance={
        hidden ? '••••' : hasFundingSource && state.tokenIn ? state.spendableBalance : '—'
      }
      availableBalance={hidden ? '••••' : state.availableBalance}
      balanceLoading={!hidden && confidential && state.balanceLoading}
      pendingBalance={hidden ? undefined : state.pendingBalance}
      slippage={state.slippage}
      quoteFee={
        state.appFee && state.tokenIn ? (
          <QuoteFeeAmount
            sourceAmountRaw={state.appFee.sourceAmountRaw}
            decimals={state.tokenIn.decimals}
            symbol={state.tokenIn.symbol}
            bps={state.appFee.bps}
          />
        ) : undefined
      }
      isQuoting={state.quoting || state.preparing}
      quoteError={state.quoteError}
      quoteReason={state.quoteReason}
      catalogError={state.catalogError}
      sourceAssetsLoading={state.tokensLoading}
      destinationAssetsLoading={state.destinationLoading}
      canGetQuote={state.connectRequired || state.canGetQuote}
      hasInsufficientFunds={state.insufficient}
      insufficientMessage={state.insufficientMessage ?? undefined}
      walletManagedRefundAddress={state.refundAddress || undefined}
      sourceAddress={state.refundAddress || undefined}
      sourceBadge={state.sourceBadge}
      sourceZcashFundingSource={state.fundingSource ?? undefined}
      destinationBadge={state.destinationBadge}
      actionLabel={state.connectRequired ? t('dapp.connect') : undefined}
      actionLoading={state.preparing || state.connecting}
      actionStatus={state.isZecSource && <SwapZcashSyncProgress />}
      amountFocusToken={state.amountFocusToken || undefined}
      maxDisabled={
        state.maxDisabled || state.preparing || state.sending || state.connecting || !state.tokenIn
      }
      maxDisabledReason={state.maxDisabledReason ?? undefined}
      focusAmountOnMount
      onAmountInChange={actions.setAmountIn}
      onMaxClick={hasFundingSource ? actions.selectMaximum : undefined}
      onSelectToken={actions.selectToken}
      onSwitchTokens={actions.switchTokens}
      onRetryTokenCatalog={actions.retryCatalog}
      onAdjustSlippage={onAdjustSlippage}
      onEnableReceiveNetwork={
        state.canEnableReceiveNetwork && currentWalletId && currentAccountId
          ? () =>
              navigate(
                `/account-networks?${new URLSearchParams({
                  walletId: currentWalletId,
                  accountId: currentAccountId
                })}`
              )
          : undefined
      }
      onRetryQuote={
        state.reverseError
          ? actions.switchTokens
          : state.retryQuoteLabel
            ? () => {
                actions.applyGasFeeSelection({ kind: 'tier', tier: 'low' })
                actions.refreshQuote()
              }
            : state.quoteRetryable
              ? actions.refreshQuote
              : undefined
      }
      retryQuoteLabel={state.retryQuoteLabel ?? getSwapQuoteRetryLabel(state.quoteReason, t)}
      onRefreshQuote={actions.refreshQuote}
      routesOpen={actions.routesOpen}
      setRoutesOpen={actions.setRoutesOpen}
      onSelectProviderRoute={actions.selectProviderRoute}
      onGetQuote={() => (state.connectRequired ? actions.connect() : actions.getQuote())}
    />
  )
}

function reviewBadge(value: string): SwapReviewAccount['badge'] {
  if (
    value === 'Public' ||
    value === 'Incognito' ||
    value === 'Confidential' ||
    value === 'transparent' ||
    value === 'shielded' ||
    value === 'bonsai'
  ) {
    return value
  }
  return undefined
}

export function OrdinarySwapReview({ actions }: { readonly actions: SwapInteractions }) {
  const { t } = useTranslation()
  const state = useSwapWorkflowState()
  const { activeAccount, currentAccount, currentWalletId } = useSwapAccount()
  const names = useWalletStore(store => store.accountDisplayNames)
  const feeTier = useSettingsStore(store => store.feeTier)
  const setFeeTier = useSettingsStore(store => store.setFeeTier)
  if (!state.tokenIn || !state.tokenOut) return null
  const amounts = presentSwapReviewAmounts(state)
  const accountName =
    activeAccount?.accountDisplayName ??
    (currentWalletId && currentAccount
      ? getAccountDisplayName(currentWalletId, currentAccount.id, currentAccount.name, names)
      : undefined)
  const signingKind = state.signingReview?.kind
  const direct = signingKind === 'exchange'
  const shield = state.domain === 'shield'
  const recipient = shield
    ? state.destinationIsConfidential
      ? ''
      : (state.confidentialReview?.destinationAddress ?? state.recipientAddress)
    : (state.review?.recipient ?? state.recipientAddress)
  const source = state.preparedTransfer?.source ?? state.walletOwnedSource
  const combined = state.pendingApproval?.combined?.limit
  const combinedNetworkFee =
    combined && source
      ? {
          amount: formatBaseUnitAmount(
            actions.gas.fee?.raw ?? (combined.approvalFeeWei + combined.swapFeeWei).toString(),
            source.networkFeeAsset.metadata.decimals
          ),
          symbol: source.networkFeeAsset.metadata.symbol
        }
      : undefined
  const showFeeTiers = state.isZecSource && state.feeFastAvailable
  const preparedFeeUnaffordable = actions.gas.transaction
    ? isPreparedSwapPrincipalUnaffordable(state.preparedTransfer)
    : isPreparedSwapFeeUnaffordable(state.preparedTransfer)
  const reviewInsufficient = state.insufficient || preparedFeeUnaffordable
  return (
    <SwapReviewView
      catalogSymbols={!shield}
      tokenIn={state.tokenIn}
      tokenOut={state.tokenOut}
      amountIn={amounts.amountIn}
      amountOut={amounts.amountOut}
      minAmountOut={amounts.minAmountOut}
      priceImpact={amounts.priceImpact}
      fromFiat={amounts.fromFiat}
      toFiat={amounts.toFiat}
      rate={amounts.rate}
      slippage={state.slippage}
      recipient={recipient}
      recipientLabel={
        state.destinationIsConfidential
          ? t('swap.domainAccount', { domain: 'NEAR Confidential' })
          : undefined
      }
      sourceAccount={{
        name: accountName,
        address: shield ? state.nativeReview?.sourceAddress : state.refundAddress,
        badge: reviewBadge(state.sourceBadge)
      }}
      destinationAccount={{
        name: accountName,
        address: recipient,
        badge: reviewBadge(state.destinationBadge)
      }}
      {...getSwapTransferDetails(source, state)}
      hasSigningReview={Boolean(signingKind)}
      signingActionLabel={
        direct || signingKind === 'batch'
          ? t('portfolio.swap')
          : signingKind === 'transaction'
            ? t('swap.signSubmit')
            : t('swap.signOrder')
      }
      provider={
        direct ? 'wrap.near' : (state.review?.router ?? state.providerName ?? 'near-confidential')
      }
      routerName={state.review?.routerName ?? state.routerName}
      sourceNetworkFee={showFeeTiers ? null : state.sourceNetworkFee}
      combinedNetworkFee={combinedNetworkFee}
      sourceFeeControl={state.isZecSource ? undefined : <SwapFeeControl actions={actions} />}
      appFee={
        state.review?.appFeeBps
          ? { sourceAmountRaw: state.review.amountIn, bps: state.review.appFeeBps }
          : shield
            ? (state.appFee ?? undefined)
            : undefined
      }
      feeTier={showFeeTiers ? feeTier : undefined}
      onFeeTierChange={showFeeTiers ? setFeeTier : undefined}
      feeByTier={showFeeTiers ? (state.feeByTier ?? undefined) : undefined}
      feeLoadingByTier={state.isZecSource ? (state.feeLoadingByTier ?? undefined) : undefined}
      feeLoading={state.isZecSource && state.feeLoading}
      fundingSource={state.fundingSource ?? undefined}
      preparationError={state.preparationError}
      reviewReason={state.reviewReason}
      quoteExpired={state.quoteExpired}
      quoteAcceptanceLabel={state.quoteAcceptanceLabel}
      quoteRefreshing={state.quoting || state.preparing}
      quoteChanges={
        <QuoteReviewChanges
          changes={state.quoteChanges}
          output={state.tokenOut}
          source={state.tokenIn}
        />
      }
      feeNotice={actions.gas.feeState?.notice}
      {...actions.gas.feeState?.submission}
      confirmDisabled={
        reviewInsufficient ||
        actions.gas.feeState?.blocked ||
        state.sending ||
        Boolean(state.quoteAcceptanceLabel)
      }
      insufficient={reviewInsufficient}
      insufficientSymbol={
        preparedFeeUnaffordable && state.preparedTransfer?.family === 'evm'
          ? state.preparedTransfer.source.networkFeeAsset.metadata.symbol
          : state.tokenIn.symbol
      }
      insufficientMessage={
        state.insufficient ? (state.insufficientMessage ?? undefined) : undefined
      }
      feeUnavailable={state.feeUnavailable}
      feeError={state.feeError}
      isLoading={state.sending || state.preparing}
      submitting={state.sending || Boolean(actions.gas.feeState?.submission)}
      onRetryFee={actions.retryFee}
      onRetryPreparation={actions.retryPreparation}
      onRefreshQuote={actions.refreshQuote}
      onAcceptNewPrice={actions.acceptNewPrice}
      onCancel={actions.cancelReview}
      onConfirm={actions.confirm}
      actionStatus={state.isZecSource && <SwapZcashSyncProgress />}
    />
  )
}

function SwapZcashSyncProgress() {
  const currentNetwork = useWalletStore(store => store.currentNetwork)
  const currentWalletId = useWalletStore(store => store.currentWalletId)
  const currentAccountId = useWalletStore(store => store.currentAccountId)
  const syncReadStatus = useZcashSyncReadStatus(currentNetwork, currentWalletId, currentAccountId)
  const syncState = useAccountDataStore(store =>
    currentWalletId ? store.getWalletSyncState(currentNetwork, currentWalletId) : null
  )
  return syncState?.isSyncing && syncReadStatus === 'available' ? (
    <ZcashSyncProgress className="mb-2 w-fit" showLabel {...syncState} />
  ) : null
}
