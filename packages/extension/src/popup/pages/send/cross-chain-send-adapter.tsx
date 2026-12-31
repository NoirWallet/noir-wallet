import { useTranslation } from '@/i18n'
import { CrossChainSendFormView } from '@/popup/components/transaction/CrossChainSendFormView'
import { CrossChainSendReviewView } from '@/popup/components/transaction/CrossChainSendReviewView'
import type { CrossChainSendDraft } from '@/services/send/cross-chain-send-assets'
import { useCrossChainSend } from '@/popup/pages/send/hooks/use-cross-chain-send'
import { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'
import { PageHeader } from '@/popup/components/common/PageHeader'
import {
  sendModeLabels,
  TransactionModeDropdown
} from '@/popup/components/transaction/TransactionModeDropdown'
import { PublicSendReviewFeeControl } from './components/public-send-review-fee-control'
import { swapFeeControls } from '@/services/swap/swap-fee-workflow'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import {
  LockedQuoteApprovalStatus,
  showsLockedQuoteApproval
} from '@/popup/pages/transactions/locked-page/components/approval-status'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import { gasStationSubmissionCopy } from '@/popup/pages/gas-station/gas-panel'
import { formatSymbol } from '@/lib/format'

export type CrossChainSendOptions = {
  draft: CrossChainSendDraft & { walletId: string; accountId: string }
  originPath: string | null
  onBack: () => void
  localDestinations?: readonly {
    option: { id: string; name: string; icon: string }
    onSelect: () => void | Promise<void>
  }[]
  onReturn: (draft: CrossChainSendDraft, action: 'network' | 'asset' | 'shield') => void
  shieldAvailable?: boolean
}

export function CrossChainSendAdapter(options: CrossChainSendOptions) {
  const { t } = useTranslation()
  const send = useCrossChainSend(options)
  const approval = useLockedQuoteApproval(send.flow)
  const returnToInput = () => send.flow.returnToInput()

  if (showsLockedQuoteApproval(send.state, true)) {
    return (
      <LockedQuoteApprovalStatus
        state={send.state}
        title="Cross-chain Send"
        showSubmitting
        onClose={returnToInput}
        onBroadcastClose={options.onBack}
        onReview={() => void send.flow.review()}
        onContinueApproval={approval.continueAfterApproval}
      />
    )
  }

  if (
    send.state.viewStep === 'review' &&
    send.state.tokenIn &&
    send.state.tokenOut &&
    send.state.review
  ) {
    const stationSubmission = gasStationSubmissionCopy(
      send.flow.gas.fundingPhase,
      send.flow.gas.fundingStatus,
      t
    )
    return (
      <div className="page-container">
        <CrossChainSendReviewView
          source={send.state.tokenIn}
          destination={send.state.tokenOut}
          sourceNetwork={send.sourceNetwork}
          sourceAddress={send.state.refundAddress}
          sourceAccountName={send.sourceAccountName}
          sourceDomain={send.sourceDomain}
          review={send.state.review}
          routeCost={send.reviewRouteCost}
          sourceNetworkFee={send.sourceNetworkFee}
          combinedNetworkFee={send.combinedNetworkFee}
          sourceFeeControl={
            send.flow.gasStationSupported ||
            swapFeeControls(send.state.preparedTransfer?.family).picker ? (
              <PublicSendReviewFeeControl send={send} />
            ) : undefined
          }
          executionTarget={send.executionTarget}
          approval={send.state.pendingApproval?.approval}
          isPreparingReview={send.state.preparing}
          isSending={send.state.sending}
          submitting={send.state.sending}
          submissionTitle={stationSubmission?.submissionTitle}
          submissionDescription={stationSubmission?.submissionDescription}
          cancelDisabled={send.state.sending}
          reviewedQuoteReady={send.reviewedQuoteReady}
          quoteExpired={send.flow.quoteExpired}
          quoteAcceptanceLabel={send.flow.quoteAcceptanceLabel}
          quoteChanges={
            <QuoteReviewChanges changes={send.flow.quoteChanges} output={send.state.tokenOut} />
          }
          transferPreparationError={send.state.preparationError}
          insufficientFunds={send.state.insufficient || send.flow.preparedFeeUnaffordable}
          insufficientSymbol={send.flow.reviewBalanceSymbol}
          feeBlocked={Boolean(send.gasBalanceNotice)}
          feeNotice={send.gasBalanceNotice}
          onRefresh={() => {
            void send.flow.review()
          }}
          onAccept={send.flow.acceptQuote}
          onRetryPreparation={() => {
            void send.flow.review()
          }}
          onCancel={returnToInput}
          onConfirm={() => {
            void send.flow.confirm()
          }}
        />
      </div>
    )
  }

  return (
    <div className="page-container">
      <PageHeader
        title={
          options.shieldAvailable ? (
            <TransactionModeDropdown
              action="Send"
              labels={sendModeLabels}
              value="public"
              options={['public', 'shield']}
              onChange={mode => {
                if (mode === 'shield') send.returnToSend('shield')
              }}
              disabled={send.state.preparing || send.state.sending}
            />
          ) : (
            'Cross-chain Send'
          )
        }
        showBack
        onBack={options.onBack}
        rightContent={
          <SwapSettingsButton
            disabled={send.state.preparing || send.state.sending}
            onChange={send.flow.retryQuote}
          />
        }
      />
      <CrossChainSendFormView
        shareForm={false}
        tokenIn={send.state.tokenIn}
        tokenOut={send.state.tokenOut}
        initializing={!send.state.tokenIn}
        sourceSymbolFallback={send.routeDisplay?.sourceSymbol}
        sourceNetworkNameFallback={send.routeDisplay?.sourceNetworkName}
        destinationNameFallback={send.routeDisplay?.destinationName}
        destinationOptions={send.destinationOptions}
        selectedDestinationChainId={send.selectedDestinationChainId}
        destinationNetworksLoading={send.destinationNetworksLoading}
        onSelectDestination={send.selectDestination}
        amount={send.flow.swap.amountDraft}
        estimatedOut={send.state.amountOut}
        payAtMost={send.payAtMost}
        routeCost={send.formRouteCost}
        appFee={send.formAppFee}
        providerName={send.activeQuote?.router}
        routerName={send.activeQuote?.routerName}
        recipient={send.state.recipientAddress}
        recipientError={send.recipientError}
        spendableBalance={send.state.spendableBalance}
        onSelectSourceAsset={() => send.returnToSend('asset')}
        isQuoting={send.state.quoting}
        quoteError={send.quoteError}
        quoteReason={send.quoteReason}
        catalogError={send.flow.swap.catalogError && !send.state.tokenIn}
        sourceAssetsLoading={send.flow.swap.areTokensLoading && !send.state.tokenIn}
        destinationAssetsLoading={send.flow.swap.destinationTokensLoading && !send.state.tokenOut}
        hasInsufficientFunds={send.state.insufficient}
        maxDisabled={send.maxDisabled}
        maxDisabledReason={send.maxDisabledReason}
        canGetQuote={send.state.canGetQuote && !send.recipientError}
        actionLoading={send.state.preparing}
        onAmountChange={value => {
          send.flow.maximum.clearMaximum()
          send.flow.swap.updateAmountIn(value)
        }}
        onMaxClick={() => {
          send.setFeeCoverage('deduct')
          send.flow.maximum.selectMaximum()
        }}
        onRecipientChange={send.flow.onRecipientAddressChange}
        onSelectRecipient={send.recipientNetworkSupported ? send.selectRecipient : undefined}
        onRetryCatalog={send.retryCatalog}
        onRetryQuote={send.onRetryQuote}
        onReview={() => {
          void send.flow.review({ feeTier: send.feeTier })
        }}
        feeCoverage={{
          value: send.feeCoverage,
          onValueChange: send.setFeeCoverage,
          coveredAmount: send.coverageAmounts.coveredAmount,
          deductedAmount: send.coverageAmounts.deductedAmount,
          symbol: send.state.tokenOut?.symbol ? formatSymbol(send.state.tokenOut.symbol) : null
        }}
      />
    </div>
  )
}
