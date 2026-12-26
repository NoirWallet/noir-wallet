import { SwapInputView } from '@/popup/pages/swap/components/swap-input-view'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { getSwapPageActions } from '@/popup/pages/swap/swap-page-actions'
import { presentSwapProvider } from '@/popup/pages/swap/utils/swap-view-model'
import { SwapFeeControlHost } from '@/popup/pages/swap/components/swap-fee-control-host'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { ZcashSyncProgress } from '@/popup/components/zcash/ZcashSyncProgress'
import { useZcashSyncReadStatus } from '@/popup/hooks/usePortfolioSnapshot'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore } from '@/store/wallet-store'
import { useNavigate } from '@/popup/provider/Router'

export function SwapInputViewHost() {
  const state = useSwapPageStore()
  const { navigate } = useNavigate()
  const provider = presentSwapProvider(state)
  const currentNetwork = useWalletStore(store => store.currentNetwork)
  const currentWalletId = useWalletStore(store => store.currentWalletId)
  const currentAccountId = useWalletStore(store => store.currentAccountId)
  const syncReadStatus = useZcashSyncReadStatus(currentNetwork, currentWalletId, currentAccountId)
  const syncState = useAccountDataStore(store =>
    currentWalletId ? store.getWalletSyncState(currentNetwork, currentWalletId) : null
  )
  const actionStatus =
    state.isZecSource && syncState?.isSyncing && syncReadStatus === 'available' ? (
      <ZcashSyncProgress className="mb-2 w-fit" showLabel {...syncState} />
    ) : undefined
  return (
    <SwapInputView
      tokenIn={state.tokenIn}
      tokenOut={state.tokenOut}
      isZecSource={state.isZecSource}
      isZecDestination={state.isZecDestination}
      requiresRecipientAddress={false}
      canSwitchTokens={state.canSwitchTokens}
      reverseUnavailableReason={state.reverseUnavailableReason}
      amountIn={state.amountIn}
      estimatedOut={state.amountOut}
      fromFiat={state.fromFiat}
      toFiat={state.toFiat}
      rate={state.rate}
      providerName={provider.providerName}
      routerName={state.routerName}
      providerAlternatives={state.providerAlternatives}
      providerSelectedAmountRaw={state.providerSelectedAmountRaw}
      providerIsBestPrice={state.providerIsBestPrice}
      showProviderCard={provider.showProviderCard}
      hideAccountDetails
      hideReceiveAddress
      addressType={state.zecDestinationType}
      destinationIsConfidential={state.destinationIsConfidential}
      destinationAddress={state.recipientAddress}
      spendableBalance={state.spendableBalance}
      availableBalance={state.availableBalance}
      pendingBalance={state.pendingBalance}
      slippage={state.slippage}
      networkFee={state.networkFee}
      networkFeeControl={<SwapFeeControlHost />}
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
      actionStatus={actionStatus}
      amountFocusToken={state.amountFocusToken || undefined}
      maxDisabled={state.maxDisabled}
      maxDisabledReason={state.maxDisabledReason ?? undefined}
      focusAmountOnMount
      onAmountInChange={value => getSwapPageActions().setAmountIn(value)}
      onMaxClick={() => getSwapPageActions().selectMaximum()}
      onRecipientAddressChange={() => {}}
      onSelectToken={side => getSwapPageActions().selectToken(side)}
      onSwitchTokens={() => getSwapPageActions().switchTokens()}
      onRetryTokenCatalog={() => getSwapPageActions().retryCatalog()}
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
          ? () => getSwapPageActions().switchTokens()
          : state.retryQuoteLabel
            ? () => {
                getSwapPageActions().applyGasFeeSelection({ kind: 'tier', tier: 'low' })
                getSwapPageActions().refreshQuote()
              }
            : state.quoteRetryable
              ? () => getSwapPageActions().refreshQuote()
              : undefined
      }
      retryQuoteLabel={state.retryQuoteLabel ?? undefined}
      onRefreshQuote={() => getSwapPageActions().refreshQuote()}
      onSelectProviderRoute={routeIndex => getSwapPageActions().selectProviderRoute(routeIndex)}
      onGetQuote={() =>
        state.connectRequired ? getSwapPageActions().connect() : getSwapPageActions().getQuote()
      }
    />
  )
}
