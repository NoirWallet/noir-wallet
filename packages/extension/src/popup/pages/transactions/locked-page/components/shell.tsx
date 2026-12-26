import { useTranslation } from '@/i18n'
import type { ReactNode } from 'react'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { Button } from '@/popup/components/ui/button'
import { SwapInputView } from '@/popup/pages/swap/components/swap-input-view'
import { SwapReviewView } from '@/popup/pages/swap/components/swap-review-view'
import { SwapApprovalSubmittedView } from '@/popup/components/transaction/SwapApprovalSubmittedView'
import { SwapStatusDisplay } from '@/popup/components/swap/SwapStatus'
import { homeActivityPath } from '@/lib/wallet-entry'
import { getChainFromAssetId } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { useLockedQuoteStore } from '@/popup/pages/transactions/locked-page/store'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import type { QuoteTermsChange } from '@/popup/services/quote-review'
import type { SwapReviewAccount } from '@/popup/pages/swap/components/swap-review-view'

export function LockedQuoteShell({
  title,
  customRecipient,
  onBack,
  onReview,
  onConfirm,
  onContinueApproval,
  onAmountChange,
  onMaxClick,
  onRecipientChange,
  quoteExpired = false,
  quoteAccepted = false,
  quoteAcceptanceLabel,
  quoteChanges = [],
  onAccept,
  amountIn,
  amountOut,
  slippage = 1,
  sendMethod,
  appFee,
  sourceNetworkFee,
  sourceFeeControl,
  networkFeeControl,
  catalogError,
  onRetryCatalog,
  onRetryQuote,
  onSelectRecipient,
  maxDisabled,
  maxDisabledReason,
  insufficient,
  insufficientSymbol,
  confirmDisabled,
  submissionTitle,
  submissionDescription,
  recipientLabel,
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
  providerName,
  inputSourceBadge
}: {
  readonly title: string
  readonly customRecipient: boolean
  readonly onBack: () => void
  readonly onReview: () => void
  readonly onConfirm: () => void
  readonly onContinueApproval: () => void
  readonly onAmountChange: (value: string) => void
  readonly onMaxClick: () => void
  readonly onRecipientChange: (value: string) => void
  readonly quoteExpired?: boolean
  readonly quoteAccepted?: boolean
  readonly quoteAcceptanceLabel?: string
  readonly quoteChanges?: readonly QuoteTermsChange[]
  readonly onAccept?: () => void
  readonly amountIn?: string
  readonly amountOut?: string
  readonly slippage?: number
  readonly sendMethod?: string
  readonly appFee?: { readonly sourceAmountRaw: string; readonly bps: number }
  readonly sourceNetworkFee?: { readonly amount: string; readonly symbol: string } | null
  readonly sourceFeeControl?: ReactNode
  readonly networkFeeControl?: ReactNode
  readonly catalogError?: boolean
  readonly onRetryCatalog?: () => void
  readonly onRetryQuote?: () => void
  readonly onSelectRecipient?: () => void
  readonly maxDisabled?: boolean
  readonly maxDisabledReason?: string
  readonly insufficient?: boolean
  readonly insufficientSymbol?: string
  readonly confirmDisabled?: boolean
  readonly submissionTitle?: string
  readonly submissionDescription?: string
  readonly recipientLabel?: string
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
  readonly providerName?: string
  readonly inputSourceBadge?: SwapReviewAccount['badge']
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const state = useLockedQuoteStore()
  const combined = state.combinedProgress
  const broadcast = combined?.status === 'broadcast' ? combined : null
  const reviewAmountIn = amountIn ?? state.amountIn
  const reviewAmountOut = amountOut ?? state.amountOut
  const reviewInsufficient = insufficient ?? state.insufficient
  const approvalClose = onApprovalClose ?? onBack

  if (state.viewStep === 'approval-pending' && combined && state.tokenIn && state.tokenOut) {
    const beforeSubmission =
      combined.status === 'broadcast'
        ? undefined
        : combined.status === 'approval-failed'
          ? {
              kind: 'approval-failed' as const,
              error: combined.message ?? t('swap.approveAgain'),
              onEdit: approvalClose
            }
          : combined.status === 'review-required'
            ? {
                kind: 'review-required' as const,
                error: combined.message ?? t('swap.checkDetails'),
                continueDisabled: state.preparing,
                onContinue: onReview
              }
            : state.approvalError
              ? {
                  kind: 'retry' as const,
                  error: state.approvalError,
                  onEdit: approvalClose,
                  disabled: state.preparing,
                  onRetry: onContinueApproval
                }
              : { kind: 'submitting' as const }
    return (
      <div className="page-container">
        <SwapStatusDisplay
          network={currentNetwork}
          status={null}
          actionName={title}
          tokenInSymbol={state.tokenIn.symbol}
          tokenOutSymbol={formatSwapReceiveSymbol(state.tokenOut)}
          amountIn={reviewAmountIn}
          amountOut={reviewAmountOut}
          originChain={state.tokenIn.blockchain || getChainFromAssetId(state.tokenIn.assetId)}
          destinationChain={state.tokenOut.blockchain}
          originTxHash={broadcast?.swapHash}
          router={state.review?.router}
          beforeSubmission={beforeSubmission}
          onClose={approvalClose}
          onViewActivity={() =>
            navigate(homeActivityPath('public', broadcast?.swapId ?? combined.approvalId))
          }
        />
      </div>
    )
  }

  if (state.viewStep === 'approval-pending' && state.submittedApproval && state.tokenIn) {
    return (
      <div className="page-container">
        <PageHeader title={t('swap.tokenApproval')} />
        <SwapApprovalSubmittedView
          approval={state.submittedApproval}
          token={state.tokenIn}
          network={currentNetwork}
          isSend
          error={state.approvalError}
          loading={state.preparing}
          disabled={state.preparing}
          awaitingHardwareSignature={state.submittedApproval.awaitingHardwareSignature === true}
          onContinue={onContinueApproval}
          onOpenActivity={() =>
            navigate(homeActivityPath('public', state.submittedApproval!.graph.root.id))
          }
        />
      </div>
    )
  }

  if (state.viewStep === 'review' && state.tokenIn && state.tokenOut) {
    return (
      <div className="page-container">
        <PageHeader title={title} showBack onBack={onBack} />
        <SwapReviewView
          tokenIn={state.tokenIn}
          tokenOut={state.tokenOut}
          amountIn={reviewAmountIn}
          amountOut={reviewAmountOut}
          minAmountOut={state.review?.minAmountOut ?? ''}
          priceImpact={undefined}
          fromFiat=""
          toFiat=""
          rate=""
          slippage={slippage}
          recipient={state.recipientAddress}
          recipientLabel={recipientLabel}
          sourceAccount={{
            ...(sourceAccountName ? { name: sourceAccountName } : {}),
            address: state.refundAddress,
            ...(sourceBadge ? { badge: sourceBadge } : {})
          }}
          sourceTransferDetails={sourceTransferDetails}
          destinationDetails={destinationDetails}
          approvalDetails={approvalDetails}
          destinationAccount={{ address: state.recipientAddress }}
          provider={state.review?.router ?? ''}
          sendMethod={sendMethod}
          appFee={appFee}
          sourceNetworkFee={sourceNetworkFee}
          sourceFeeControl={sourceFeeControl}
          preparationError={state.preparationError}
          quoteExpired={quoteExpired}
          quoteAcceptanceLabel={quoteAcceptanceLabel}
          quoteChanges={
            state.tokenOut ? (
              <QuoteReviewChanges changes={quoteChanges} output={state.tokenOut} />
            ) : undefined
          }
          confirmDisabled={
            confirmDisabled ??
            (reviewInsufficient || state.sending || !quoteAccepted || Boolean(quoteAcceptanceLabel))
          }
          insufficient={reviewInsufficient}
          insufficientSymbol={insufficientSymbol}
          isLoading={state.sending || state.preparing}
          submitting={state.sending}
          submissionTitle={submissionTitle}
          submissionDescription={submissionDescription}
          onRetryFee={() => {}}
          onRetryPreparation={onReview}
          onRefreshQuote={onReview}
          onAcceptNewPrice={onAccept ?? (() => {})}
          onCancel={onBack}
          onConfirm={onConfirm}
        />
      </div>
    )
  }

  return (
    <div className="page-container">
      <PageHeader title={title} showBack onBack={onBack} rightContent={inputHeaderRight} />
      <SwapInputView
        tokenIn={state.tokenIn}
        tokenOut={state.tokenOut}
        isZecSource={Boolean(
          state.tokenIn?.blockchain === 'zec' || state.tokenIn?.symbol === 'ZEC'
        )}
        isZecDestination={Boolean(
          state.tokenOut?.blockchain === 'zec' || state.tokenOut?.symbol === 'ZEC'
        )}
        requiresRecipientAddress={customRecipient}
        canSwitchTokens={false}
        hideSwitchAssets
        sourceAssetLocked
        destinationAssetLocked
        addressType="transparent"
        amountIn={state.amountIn}
        estimatedOut={state.amountOut}
        fromFiat=""
        toFiat=""
        rate=""
        destinationAddress={state.recipientAddress}
        spendableBalance={state.spendableBalance}
        availableBalance={state.spendableBalance}
        pendingBalance="0"
        slippage={slippage}
        providerName={providerName}
        quoteFee={quoteFee}
        sourceBadge={inputSourceBadge}
        isQuoting={state.quoting || state.preparing}
        quoteError={quoteError === undefined ? state.quoteError : quoteError}
        catalogError={catalogError ?? false}
        sourceAssetsLoading={!state.tokenIn}
        destinationAssetsLoading={!state.tokenOut}
        canGetQuote={canGetQuote ?? state.canGetQuote}
        hasInsufficientFunds={reviewInsufficient}
        maxDisabled={maxDisabled}
        maxDisabledReason={maxDisabledReason}
        networkFeeControl={networkFeeControl}
        onAmountInChange={onAmountChange}
        onMaxClick={onMaxClick}
        onRecipientAddressChange={onRecipientChange}
        onSelectRecipientFromWallet={onSelectRecipient}
        onSelectToken={() => {}}
        onSwitchTokens={() => {}}
        onRetryTokenCatalog={onRetryCatalog ?? (() => {})}
        onRetryQuote={onRetryQuote}
        onGetQuote={onReview}
      />
      {state.preparationError && (
        <div className="page-footer">
          <Button size="wallet" className="w-full" onClick={onReview}>
            {t('common.continue')}
          </Button>
        </div>
      )}
    </div>
  )
}
