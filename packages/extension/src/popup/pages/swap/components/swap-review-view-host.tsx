import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { quoteAcceptanceLabelFor } from '@/popup/components/swap/swap-copy'
import { useTranslation } from '@/i18n'
import { SwapReviewView } from '@/popup/pages/swap/components/swap-review-view'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { getSwapPageActions } from '@/popup/pages/swap/swap-page-actions'
import { presentSwapReviewAmounts } from '@/popup/pages/swap/utils/swap-view-model'
import { isPreparedSwapFeeUnaffordable } from '@/popup/services/swap-page-model'
import { useSettingsStore } from '@/store/settings-store'
import { SwapFeeControlHost } from '@/popup/pages/swap/components/swap-fee-control-host'
import type { SwapReviewAccount } from '@/popup/pages/swap/components/swap-review-view'
import { ZcashSyncProgress } from '@/popup/components/zcash/ZcashSyncProgress'
import { useZcashSyncReadStatus } from '@/popup/hooks/usePortfolioSnapshot'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore } from '@/store/wallet-store'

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

export function SwapReviewViewHost() {
  const { t } = useTranslation()
  const state = useSwapPageStore()
  const feeTier = useSettingsStore(store => store.feeTier)
  const setFeeTier = useSettingsStore(store => store.setFeeTier)
  const currentNetwork = useWalletStore(store => store.currentNetwork)
  const currentWalletId = useWalletStore(store => store.currentWalletId)
  const currentAccountId = useWalletStore(store => store.currentAccountId)
  const syncReadStatus = useZcashSyncReadStatus(currentNetwork, currentWalletId, currentAccountId)
  const syncState = useAccountDataStore(store =>
    currentWalletId ? store.getWalletSyncState(currentNetwork, currentWalletId) : null
  )
  if (!state.tokenIn || !state.tokenOut) return null
  const amounts = presentSwapReviewAmounts(state)
  const preparedFeeUnaffordable =
    state.gasPayer !== 'station' && isPreparedSwapFeeUnaffordable(state.preparedTransfer)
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
      sourceFeeControl={state.isZecSource ? undefined : <SwapFeeControlHost />}
      appFee={state.appFee ?? undefined}
      feeTier={state.isZecSource ? feeTier : undefined}
      onFeeTierChange={
        state.isZecSource
          ? tier => {
              setFeeTier(tier)
              getSwapPageActions().invalidateQuote()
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
      confirmDisabled={reviewInsufficient || state.sending || Boolean(state.quoteAcceptanceLabel)}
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
      onRetryFee={() => getSwapPageActions().retryFee()}
      onRetryPreparation={() => getSwapPageActions().retryPreparation()}
      onRefreshQuote={() => getSwapPageActions().refreshQuote()}
      onAcceptNewPrice={() => getSwapPageActions().acceptNewPrice()}
      onCancel={() => getSwapPageActions().cancelReview()}
      onConfirm={() => getSwapPageActions().confirm()}
      actionStatus={
        state.isZecSource && syncState?.isSyncing && syncReadStatus === 'available' ? (
          <ZcashSyncProgress className="mb-2 w-fit" showLabel {...syncState} />
        ) : state.quoteAcceptanceLabel ? undefined : (
          quoteAcceptanceLabelFor(t, { changes: [], acceptLabel: undefined })
        )
      }
    />
  )
}
