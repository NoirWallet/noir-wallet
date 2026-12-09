import { ShieldSwap } from './shield-swap'
import { ZEC_DECIMALS } from '@/config/wallet'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { useNavigate } from '../../../provider/Router'
import { useSharedSendForm } from '../../../components/transaction/SendFormLayout'
import { TransactionNotice } from '../../../components/transaction/TransactionNotice'
import { Button } from '../../../components/ui/button'
import { ExecutionAccountSelectorDialog } from '../../../components/account/ExecutionAccountSelector'
import {
  resolveCrossChainSendUnavailable,
  resolveCrossChainWithdrawUnavailable,
  resolvePublicPrivacySendUnavailable,
  resolveSwapUnavailableNotice,
  resolveTransferPreparationStatusError
} from '../utils/swap-page-view-model'
import { useSwapPageStore, useSwapPageView, type SwapPageSnapshot } from '../swap-page-store'
import type { SwapPageSources } from '../types'

import { renderSwapApprovalPending, renderSwapApprovalProgress } from './swap-approval-screen'
import { renderSwapInput } from './swap-input-screen'
import { SwapPreparingTransfer } from './swap-preparing-transfer'
import { renderSwapReview } from './swap-review-screen'
import { SwapReviewResume } from './swap-review-resume'
import { ShieldSwapPickers } from './shield-swap-pickers'
import { SwapHeader } from './swap-header'

export function SwapPageShell({
  actions,
  quote,
  session
}: {
  readonly actions: SwapPageSnapshot
  readonly quote: SwapPageSnapshot
  readonly session: SwapPageSnapshot
}) {
  const crossChainSend = useSwapPageStore(state => state.crossChainSend) ?? undefined
  const { goBack, navigate } = useNavigate()
  const sharedSendLayout = useSharedSendForm()
  const {
    autoReviewRequested,
    crossChainSendRequested,
    currentNetwork,
    destinationMode,
    effectiveAccountId,
    effectiveWalletId,
    executionSourceMode,
    hasInsufficientFunds,
    isPrivateFunding,
    lockedAssetFlowRequested,
    ordinarySwapRequested,
    portfolio,
    privateTransferRequested,
    publicPrivacySendRequested,
    swap,
    transferPreparationError,
    viewStep,
    walletDestinationTarget
  } = useSwapPageView()
  const {
    balanceDomainPending,
    handleDestinationModeChange,
    handleSourceModeChange,
    returnFromPublicPrivacySend,
    selectNativeZecSource
  } = actions
  const transferPreparationStatusError = resolveTransferPreparationStatusError({
    transferPreparationError,
    catalogError: Boolean(swap.catalogError),
    lockedAssetUnavailable:
      lockedAssetFlowRequested &&
      swap.selectionReady &&
      !swap.areTokensLoading &&
      !swap.destinationTokensLoading &&
      !session.walletSourcesLoading &&
      !session.lockedAssetSelectionPending &&
      !session.lockedAssetFlowReady,
    insufficientSymbol:
      hasInsufficientFunds &&
      swap.tokenIn &&
      !session.walletSourcesLoading &&
      session.lockedAssetFlowReady
        ? swap.tokenIn.symbol
        : null,
    quoteError: swap.quoteError
  })
  const preparingSimplifiedTransfer =
    lockedAssetFlowRequested && autoReviewRequested && viewStep === 'input'
  const publicPrivacySendInitializing =
    session.walletSourcesLoading ||
    !swap.selectionReady ||
    swap.areTokensLoading ||
    swap.destinationTokensLoading ||
    session.lockedAssetSelectionPending
  const publicPrivacySendUnavailable = resolvePublicPrivacySendUnavailable({
    publicPrivacySendRequested,
    initializing: publicPrivacySendInitializing,
    routeReady: session.publicPrivacySendRouteReady,
    lockedAssetFlowReady: session.lockedAssetFlowReady,
    fundingReady: session.publicPrivacySendFundingReady
  })
  const crossChainSendUnavailable = resolveCrossChainSendUnavailable({
    crossChainSendRequested,
    mainnet: currentNetwork === 'mainnet',
    hasSourceAssetId: Boolean(session.requestedSourceAssetId)
  })
  const crossChainWithdrawUnavailable = resolveCrossChainWithdrawUnavailable({
    crossChainWithdrawRequested: session.crossChainWithdrawRequested,
    accountNetworksLoading: session.accountNetworksLoading,
    hasRoute: Boolean(session.crossChainWithdrawRoute),
    tokensLoading: swap.areTokensLoading,
    destinationTokensLoading: swap.destinationTokensLoading,
    selectionPending: session.lockedAssetSelectionPending,
    flowReady: session.lockedAssetFlowReady
  })
  const unavailableNotice = resolveSwapUnavailableNotice({
    legacyShieldSwapRequested: session.legacyShieldSwapRequested,
    publicPrivacySendUnavailable,
    crossChainWithdrawUnavailable,
    crossChainSendUnavailable,
    catalogError: Boolean(swap.catalogError)
  })

  const crossChainSendMode =
    (session.crossChainDraftPending
      ? session.requestedCrossChainSourceMode
      : executionSourceMode) === 'private'
      ? 'private'
      : 'public'
  const sources: SwapPageSources = {
    actions,
    crossChainSend,
    crossChainSendMode,
    quote,
    session,
    transferPreparationStatusError
  }
  const renderContent = () =>
    renderSwapApprovalProgress({ ...sources, goBack, navigate }) ??
    SwapReviewResume(sources) ??
    renderSwapApprovalPending({ ...sources, navigate }) ??
    renderSwapReview(sources) ??
    renderSwapInput({ ...sources, navigate, sharedSendLayout })

  return (
    <div
      className={
        sharedSendLayout && crossChainSendMode === 'public' ? 'contents' : 'page-container'
      }
    >
      <SwapHeader
        availableBalanceDomains={session.availableBalanceDomains}
        balanceAction={session.balanceAction}
        balanceDomainPending={balanceDomainPending}
        committedBalanceDomain={session.committedBalanceDomain}
        confidentialShieldAvailable={session.confidentialShieldAvailable}
        crossChainDraftPending={session.crossChainDraftPending}
        crossChainSendMode={crossChainSendMode}
        currentAccount={session.currentAccount}
        currentAccountId={session.currentAccountId}
        currentWalletId={session.currentWalletId}
        getHeaderProps={actions.getHeaderProps}
        handleBalanceDomainChange={actions.handleBalanceDomainChange}
        handleReturnToInput={actions.handleReturnToInput}
        invalidateQuoteForSettings={actions.invalidateQuoteForSettings}
        resumingApprovalReview={actions.resumingApprovalReview}
        returnFromCrossChainSend={session.returnFromCrossChainSend}
        returnFromPublicPrivacySend={returnFromPublicPrivacySend}
        shieldBusy={session.shieldBusy}
        shieldReviewing={session.shieldReviewing}
        showCombinedSwapProgress={actions.showCombinedSwapProgress}
        storageV2Account={session.storageV2Account}
        storeBalance={session.storeBalance}
        zcashKeySource={session.zcashKeySource}
      />
      <div className="contents" inert={balanceDomainPending} aria-busy={balanceDomainPending}>
        {ordinarySwapRequested &&
          (session.visitedShieldScope === session.shieldPanelScope ||
            session.confidentialShieldSwapActive) && (
            <div
              hidden={!session.confidentialShieldSwapActive}
              className={
                session.confidentialShieldSwapActive ? 'flex min-h-0 flex-1 flex-col' : undefined
              }
            >
              <ShieldSwap
                active={session.confidentialShieldSwapActive}
                portfolio={portfolio}
                portfolioLoading={session.walletSourcesLoading}
                tokens={session.shieldCatalogTokens}
                sharedPair={session.displaySharedPair}
                preferenceScope={
                  session.swapPreferencesHydrated ? session.swapPreferenceScope : null
                }
                onRefreshPortfolio={session.refreshShieldPortfolio}
                amountFocusToken={session.amountFocusToken}
                onStateChange={session.handleShieldFormStateChange}
                onSelectNativeZecSwap={destination =>
                  selectNativeZecSource('shielded', destination)
                }
                onSelectTransparentZecSwap={destination =>
                  selectNativeZecSource('transparent', destination)
                }
                nativeZecAddresses={
                  session.hasManagedZcashDestination ? session.currentAccount?.addresses : undefined
                }
                nativeZecTransparentRaw={
                  session.nativeZecShieldAvailable &&
                  !getFundingSourceUnavailableReason(session.zcashKeySource, 'transparent')
                    ? parseDisplayUnitAmount(
                        getFundingBalance(session.storeBalance, 'transparent').available,
                        ZEC_DECIMALS
                      )
                    : null
                }
                network={currentNetwork}
                walletId={session.currentWalletId}
                accountId={session.currentAccountId}
                account={
                  effectiveWalletId && effectiveAccountId
                    ? {
                        walletId: effectiveWalletId,
                        accountId: effectiveAccountId
                      }
                    : null
                }
                activeAccount={session.storageV2Account}
                confidentialShieldAvailable={session.confidentialShieldAvailable}
                keySource={session.currentWallet?.keySource}
              />
            </div>
          )}
        {ordinarySwapRequested &&
        session.confidentialShieldSwapActive ? null : unavailableNotice ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 text-center">
            {unavailableNotice.kind === 'retry-catalog' ? (
              <TransactionNotice
                message={unavailableNotice.message}
                onRetry={swap.retryTokenCatalog}
                className="w-full"
              />
            ) : (
              <>
                <TransactionNotice
                  className="w-full"
                  tone="warning"
                  message={unavailableNotice.message}
                />
                <Button
                  variant="outline"
                  className="mt-5"
                  onClick={
                    session.legacyShieldSwapRequested
                      ? () => navigate('/swap', { replace: true })
                      : publicPrivacySendRequested
                        ? returnFromPublicPrivacySend
                        : session.crossChainWithdrawRequested
                          ? goBack
                          : () => navigate('/send')
                  }
                >
                  {session.legacyShieldSwapRequested
                    ? 'Back to Swap'
                    : session.crossChainWithdrawRequested
                      ? 'Back'
                      : 'Back to Send'}
                </Button>
              </>
            )}
          </div>
        ) : viewStep === 'approval-pending' ? (
          renderContent()
        ) : preparingSimplifiedTransfer ? (
          <SwapPreparingTransfer {...sources} />
        ) : (
          renderContent()
        )}
      </div>
      {!swap.isZecSource && !isPrivateFunding && !privateTransferRequested && (
        <ExecutionAccountSelectorDialog
          open={session.sourceSelectorOpen}
          onOpenChange={session.setSourceSelectorOpen}
          value={session.sourceMode}
          onSelect={handleSourceModeChange}
          privateAvailable={Boolean(session.privateWalletOwnedSource)}
          mainAddress={session.walletSourceQuoteTarget?.address}
          privateAddress={session.sourcePrivateExecutionAddress}
          mainBalance={session.mainWalletSpendableBalance}
          privateBalance={session.privateWalletSpendableBalance}
          symbol={swap.tokenIn?.symbol}
        />
      )}
      {session.privateSwapRequested && !ordinarySwapRequested && (
        <ExecutionAccountSelectorDialog
          open={session.destinationSelectorOpen}
          onOpenChange={session.setDestinationSelectorOpen}
          value={destinationMode}
          onSelect={handleDestinationModeChange}
          privateAvailable={Boolean(
            swap.tokenOut && session.supportsPrivateDestination(swap.tokenOut)
          )}
          mainAddress={
            walletDestinationTarget?.kind === 'evm' ? walletDestinationTarget.address : undefined
          }
          privateAddress={session.destinationPrivateExecutionAddress}
          purpose="destination"
        />
      )}
      <ShieldSwapPickers {...sources} />
    </div>
  )
}
