import { useTranslation } from '@/i18n'
import { formatBaseUnitAmount } from '@/lib/number-format'
import type { ReactNode } from 'react'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { Button } from '@/popup/components/ui/button'
import { SwapInputView } from '@/popup/pages/swap/components/swap-input-view'
import { SwapReviewHeader, SwapReviewView } from '@/popup/pages/swap/components/swap-review-view'
import { calculateSwapPriceImpact, getSwapAmountValues } from '@/services/swap/swap-estimate'
import { LockedQuoteApprovalStatus, showsLockedQuoteApproval } from './approval-status'
import { BalanceTransferReview } from './balance-transfer-review'
import type { useLockedQuoteFlow } from '../hooks/use-locked-quote-flow'
import type { RheaSwapProviderView } from '@/core/swap/rhea-quote-view'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import type { SwapReviewAccount } from '@/popup/pages/swap/components/swap-review-view'

export function LockedQuoteShell({
  flow,
  title,
  onBack,
  onReview,
  onContinueApproval,
  amountIn,
  amountOut,
  slippage = 1,
  sendMethod,
  appFee,
  sourceNetworkFee,
  sourceFeeControl,
  feeNotice,
  catalogError,
  onRetryCatalog,
  onRetryQuote,
  maxDisabled,
  maxDisabledReason,
  insufficient,
  insufficientSymbol,
  confirmDisabled,
  submissionTitle,
  submissionDescription,
  sourceBadge,
  inputHeaderRight,
  onApprovalClose,
  sourceAccountName,
  sourceTransferDetails,
  destinationDetails,
  approvalDetails,
  quoteError,
  canGetQuote,
  quoteFee,
  provider,
  inputSourceBadge
}: {
  readonly flow: ReturnType<typeof useLockedQuoteFlow>
  readonly title: string
  readonly onBack: () => void
  readonly onReview?: () => void
  readonly onContinueApproval: () => void
  readonly amountIn?: string
  readonly amountOut?: string
  readonly slippage?: number
  readonly sendMethod?: string
  readonly appFee?: { readonly sourceAmountRaw: string; readonly bps: number }
  readonly sourceNetworkFee?: { readonly amount: string; readonly symbol: string } | null
  readonly sourceFeeControl?: ReactNode
  readonly feeNotice?: string | null
  readonly catalogError?: boolean
  readonly onRetryCatalog?: () => void
  readonly onRetryQuote?: () => void
  readonly maxDisabled?: boolean
  readonly maxDisabledReason?: string
  readonly insufficient?: boolean
  readonly insufficientSymbol?: string
  readonly confirmDisabled?: boolean
  readonly submissionTitle?: string
  readonly submissionDescription?: string
  readonly sourceBadge?: 'Public' | 'Incognito' | 'Confidential'
  readonly inputHeaderRight?: ReactNode
  readonly onApprovalClose?: () => void
  readonly sourceAccountName?: string
  readonly sourceTransferDetails?: {
    readonly network: string
    readonly chainIcon: string
    readonly sender: string
    readonly executionTarget: {
      readonly label: 'Deposit address' | 'Contract'
      readonly address: string
    } | null
  } | null
  readonly destinationDetails?: { readonly network: string; readonly chainIcon?: string }
  readonly approvalDetails?: {
    readonly spender: string
    readonly amount: string
    readonly symbol: string
  }
  readonly quoteError?: string | null
  readonly canGetQuote?: boolean
  readonly quoteFee?: ReactNode
  readonly provider?: RheaSwapProviderView
  readonly inputSourceBadge?: SwapReviewAccount['badge']
}) {
  const { t } = useTranslation()
  const { state, quoteExpired, quoteAccepted, quoteAcceptanceLabel, quoteChanges } = flow
  const review = onReview ?? (() => void flow.review())
  const reviewAmountIn =
    amountIn ??
    (state.review && state.tokenIn
      ? formatBaseUnitAmount(state.review.amountIn, state.tokenIn.decimals)
      : state.amountIn)
  const reviewAmountOut =
    amountOut ??
    (state.review && state.tokenOut
      ? formatBaseUnitAmount(state.review.estimatedOut, state.tokenOut.decimals)
      : state.amountOut)
  const recipient = state.review?.recipient ?? state.recipientAddress
  const reviewInsufficient = insufficient ?? state.insufficient
  const approvalClose = onApprovalClose ?? onBack
  const balanceAction = flow.privateBalanceTransfer
    ? t('swap.confirmAction', {
        action: flow.sourceMode === 'private' ? t('portfolio.withdraw') : t('portfolio.deposit')
      })
    : undefined
  const signingKind = state.signingReview?.kind
  const feeState = flow.managedFee || state.sending ? flow.feeState : null

  if (showsLockedQuoteApproval(state)) {
    return (
      <LockedQuoteApprovalStatus
        state={state}
        title={title}
        amountIn={reviewAmountIn}
        amountOut={reviewAmountOut}
        onClose={approvalClose}
        onReview={review}
        onContinueApproval={onContinueApproval}
      />
    )
  }

  if (state.viewStep === 'review' && state.tokenIn && state.tokenOut) {
    if (balanceAction && state.review && flow.walletOwnedSource) {
      return (
        <BalanceTransferReview
          flow={flow}
          title={balanceAction}
          accountName={sourceAccountName}
          networkFee={sourceNetworkFee}
          feeControl={sourceFeeControl}
          onCancel={onBack}
        />
      )
    }
    const values = {
      amountIn: reviewAmountIn,
      amountOut: reviewAmountOut,
      tokenInPrice: flow.swap.tokenInPrice,
      tokenOutPrice: flow.swap.tokenOutPrice
    }
    return (
      <div className="page-container">
        {sendMethod ? (
          <SwapReviewHeader
            title={t('send.confirmSend')}
            sending={state.sending}
            onClose={onBack}
          />
        ) : (
          <PageHeader title={title} showBack onBack={onBack} />
        )}
        <SwapReviewView
          tokenIn={state.tokenIn}
          tokenOut={state.tokenOut}
          amountIn={reviewAmountIn}
          amountOut={reviewAmountOut}
          minAmountOut={state.review?.minAmountOut ?? ''}
          priceImpact={calculateSwapPriceImpact(flow.swap)}
          {...getSwapAmountValues(values)}
          slippage={slippage}
          recipient={recipient}
          sourceAccount={{
            ...(sourceAccountName ? { name: sourceAccountName } : {}),
            address: state.refundAddress,
            ...(sourceBadge ? { badge: sourceBadge } : {})
          }}
          sourceTransferDetails={sourceTransferDetails}
          destinationDetails={destinationDetails}
          approvalDetails={approvalDetails}
          confirmLabel={balanceAction ?? t('common.confirm')}
          hasSigningReview={Boolean(state.signingReview)}
          signingActionLabel={
            balanceAction ??
            (signingKind === 'transaction' || signingKind === 'batch'
              ? t('swap.signSubmit')
              : t('swap.signOrder'))
          }
          destinationAccount={{ address: recipient }}
          provider={state.review ?? undefined}
          sendMethod={sendMethod}
          appFee={
            state.review?.appFeeBps
              ? { sourceAmountRaw: state.review.amountIn, bps: state.review.appFeeBps }
              : appFee
          }
          sourceNetworkFee={sourceNetworkFee}
          sourceFeeControl={sourceFeeControl}
          feeNotice={feeState?.notice ?? feeNotice}
          preparationError={
            state.preparationError ?? (!flow.reviewMatchesRequest ? t('swap.inputsChanged') : null)
          }
          quoteExpired={quoteExpired}
          quoteAcceptanceLabel={quoteAcceptanceLabel}
          quoteChanges={
            state.tokenOut ? (
              <QuoteReviewChanges changes={quoteChanges} output={state.tokenOut} />
            ) : undefined
          }
          confirmDisabled={
            confirmDisabled ||
            (flow.managedFee && (!feeState || feeState.blocked)) ||
            !flow.reviewMatchesRequest ||
            (!quoteAccepted && !quoteAcceptanceLabel)
          }
          insufficient={reviewInsufficient}
          insufficientSymbol={insufficientSymbol}
          isLoading={state.sending || state.preparing}
          submitting={state.sending}
          submissionTitle={feeState?.submission?.submissionTitle ?? submissionTitle}
          submissionDescription={
            feeState?.submission?.submissionDescription ?? submissionDescription
          }
          onRetryFee={review}
          onRetryPreparation={review}
          onRefreshQuote={review}
          onAcceptNewPrice={flow.acceptQuote}
          onCancel={onBack}
          onConfirm={flow.confirm}
        />
      </div>
    )
  }

  return (
    <div className="page-container">
      <PageHeader title={title} showBack onBack={onBack} rightContent={inputHeaderRight} />
      <SwapInputView
        routesOpen={flow.routesOpen}
        setRoutesOpen={flow.setRoutesOpen}
        tokenIn={state.tokenIn}
        tokenOut={state.tokenOut}
        isZecSource={Boolean(
          state.tokenIn?.blockchain === 'zec' || state.tokenIn?.symbol === 'ZEC'
        )}
        isZecDestination={Boolean(
          state.tokenOut?.blockchain === 'zec' || state.tokenOut?.symbol === 'ZEC'
        )}
        requiresRecipientAddress={flow.requiresRecipientAddress}
        hideReceiveAddress={!flow.recipientEditable}
        recipientError={flow.recipientError}
        canSwitchTokens={false}
        hideSwitchAssets
        sourceAssetLocked
        destinationAssetLocked
        addressType="transparent"
        amountIn={flow.swap.amountDraft}
        estimatedOut={state.amountOut}
        fromFiat=""
        toFiat=""
        rate=""
        destinationAddress={state.recipientAddress}
        spendableBalance={state.spendableBalance}
        availableBalance={state.spendableBalance}
        pendingBalance="0"
        slippage={slippage}
        provider={provider}
        quoteFee={quoteFee}
        sourceBadge={inputSourceBadge}
        isQuoting={state.quoting || state.preparing}
        quoteReason={state.quoteReason}
        quoteError={
          (quoteError === undefined ? state.quoteError : quoteError) ?? state.preparationError
        }
        catalogError={catalogError ?? false}
        sourceAssetsLoading={!state.tokenIn}
        destinationAssetsLoading={!state.tokenOut}
        canGetQuote={canGetQuote ?? state.canGetQuote}
        hasInsufficientFunds={reviewInsufficient}
        maxDisabled={maxDisabled}
        maxDisabledReason={maxDisabledReason}
        onAmountInChange={flow.swap.updateAmountIn}
        onMaxClick={flow.maximum.selectMaximum}
        onRecipientAddressChange={
          flow.recipientEditable ? flow.onRecipientAddressChange : undefined
        }
        onSelectToken={() => {}}
        onSwitchTokens={() => {}}
        onRetryTokenCatalog={onRetryCatalog ?? (() => {})}
        onRetryQuote={onRetryQuote}
        onGetQuote={review}
      />
      {state.preparationError && flow.liveQuoteRequest && (
        <div className="page-footer">
          <Button
            size="wallet"
            className="w-full"
            disabled={state.preparing || state.sending || canGetQuote === false}
            onClick={review}
          >
            {t('common.continue')}
          </Button>
        </div>
      )}
    </div>
  )
}
