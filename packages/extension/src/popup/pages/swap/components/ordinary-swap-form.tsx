import { SwapInputView } from '@/popup/pages/swap/components/swap-input-view'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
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
  const hasFundingSource = state.isZecSource || Boolean(state.refundAddress)
  const currentWalletId = useWalletStore(store => store.currentWalletId)
  const currentAccountId = useWalletStore(store => store.currentAccountId)
  return (
    <SwapInputView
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
      spendableBalance={hasFundingSource ? state.spendableBalance : '—'}
      availableBalance={state.availableBalance}
      pendingBalance={state.pendingBalance}
      slippage={state.slippage}
      networkFee={state.tokenIn ? state.networkFee : undefined}
      networkFeeControl={state.tokenIn ? <SwapFeeControl actions={actions} /> : undefined}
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
      feeIsApproximate={state.feeIsApproximate}
      isQuoting={state.quoting || state.preparing}
      quoteError={state.quoteError}
      catalogError={state.catalogError}
      sourceAssetsLoading={state.tokensLoading}
      destinationAssetsLoading={state.destinationLoading}
      canGetQuote={state.canGetQuote}
      hasInsufficientFunds={state.insufficient}
      insufficientMessage={state.insufficientMessage ?? undefined}
      walletManagedRefundAddress={state.refundAddress || undefined}
      sourceAddress={state.refundAddress || undefined}
      sourceBadge={state.sourceBadge}
      sourceZcashFundingSource={state.fundingSource ?? undefined}
      destinationBadge={state.destinationBadge}
      actionLabel={state.actionLabel || undefined}
      actionLoading={state.preparing || state.connectRequired}
      actionStatus={state.isZecSource && <SwapZcashSyncProgress />}
      amountFocusToken={state.amountFocusToken || undefined}
      maxDisabled={state.maxDisabled}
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
      retryQuoteLabel={state.retryQuoteLabel ?? getSwapQuoteRetryLabel(state.quoteError, t)}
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
  const feeTier = useSettingsStore(store => store.feeTier)
  const setFeeTier = useSettingsStore(store => store.setFeeTier)
  if (!state.tokenIn || !state.tokenOut) return null
  const amounts = presentSwapReviewAmounts(state)
  const preparedFeeUnaffordable = actions.gas.transaction
    ? isPreparedSwapPrincipalUnaffordable(state.preparedTransfer)
    : isPreparedSwapFeeUnaffordable(state.preparedTransfer)
  const reviewInsufficient = state.insufficient || preparedFeeUnaffordable
  return (
    <SwapReviewView
      tokenIn={state.tokenIn}
      tokenOut={state.tokenOut}
      amountIn={amounts.amountIn}
      amountOut={amounts.amountOut}
      minAmountOut={amounts.minAmountOut}
      priceImpact={amounts.priceImpact}
      fromFiat={amounts.fromFiat}
      toFiat={amounts.toFiat}
      rate={state.rate}
      slippage={state.slippage}
      recipient={state.recipientAddress}
      recipientLabel={
        state.destinationIsConfidential
          ? t('swap.domainAccount', { domain: 'NEAR Confidential' })
          : undefined
      }
      sourceAccount={{
        address: state.refundAddress,
        badge: reviewBadge(state.sourceBadge)
      }}
      destinationAccount={{
        address: state.destinationIsConfidential ? undefined : state.recipientAddress,
        badge: reviewBadge(state.destinationBadge)
      }}
      provider={state.providerName ?? state.review?.router ?? 'near-confidential'}
      routerName={state.routerName}
      sourceNetworkFee={state.sourceNetworkFee}
      sourceFeeControl={state.isZecSource ? undefined : <SwapFeeControl actions={actions} />}
      appFee={state.appFee ?? undefined}
      feeTier={state.isZecSource ? feeTier : undefined}
      onFeeTierChange={
        state.isZecSource
          ? tier => {
              setFeeTier(tier)
              actions.invalidateQuote()
            }
          : undefined
      }
      feeByTier={state.isZecSource ? (state.feeByTier ?? undefined) : undefined}
      feeLoadingByTier={state.isZecSource ? (state.feeLoadingByTier ?? undefined) : undefined}
      fundingSource={state.fundingSource ?? undefined}
      preparationError={state.preparationError}
      quoteExpired={state.quoteExpired}
      quoteAcceptanceLabel={state.quoteAcceptanceLabel}
      quoteRefreshing={state.quoting || state.preparing}
      quoteChanges={<QuoteReviewChanges changes={state.quoteChanges} output={state.tokenOut} />}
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
      submitting={state.sending}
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
