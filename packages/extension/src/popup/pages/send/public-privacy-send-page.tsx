import { Navigate } from 'react-router-dom'
import { usePublicPrivacySend } from '@/popup/pages/send/hooks/use-public-privacy-send'
import { useTranslation } from '@/i18n'
import { LockedQuoteShell } from '@/popup/pages/transactions/locked-page/components/shell'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import { gasStationSubmissionCopy } from '@/popup/pages/gas-station/gas-panel'
import { PrivacySendFeeControl } from './components/privacy-send-fee-control'
import { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'

export function PublicPrivacySendPage() {
  const { t } = useTranslation()
  const send = usePublicPrivacySend()
  const approval = useLockedQuoteApproval(send.flow, { purpose: 'public-private-send' })

  if (send.waitingForResumeRewrite) return null
  if (send.invalidRoute) return <Navigate to="/send" replace />

  const { insufficient, viewStep, tokenIn, quote } = send.flow.state
  const { quoteAccepted, quoteAcceptanceLabel } = send.flow
  const stationSubmission = gasStationSubmissionCopy(
    send.flow.gas.fundingPhase,
    send.flow.gas.fundingStatus,
    t
  )
  return (
    <LockedQuoteShell
      flow={send.flow}
      title="Send"
      customRecipient
      onBack={send.returnToSend}
      onApprovalClose={() => send.flow.returnToInput()}
      inputHeaderRight={
        viewStep === 'input' ? (
          <SwapSettingsButton disabled={send.flow.swap.isQuoting} onChange={send.flow.retryQuote} />
        ) : undefined
      }
      onReview={() => {
        void send.flow.review({ feeTier: send.feeTier, feeEdit: send.formFeeEdit ?? undefined })
      }}
      onContinueApproval={approval.continueAfterApproval}
      amountIn={send.reviewedAmountIn}
      amountOut={send.reviewedAmountOut}
      slippage={send.flow.swap.slippage}
      sendMethod="NEAR Confidential"
      appFee={send.appFee}
      sourceNetworkFee={send.sourceNetworkFee}
      sourceFeeControl={<PrivacySendFeeControl send={send} review />}
      networkFeeControl={<PrivacySendFeeControl send={send} review={false} />}
      catalogError={Boolean(send.flow.swap.catalogError && !send.flow.swap.tokenIn)}
      onRetryCatalog={() => send.flow.swap.retryTokenCatalog()}
      onRetryQuote={
        send.flow.quoteRetryable && send.flow.liveQuoteRequest ? send.flow.retryQuote : undefined
      }
      onSelectRecipient={send.recipientNetworkSupported ? send.selectRecipient : undefined}
      maxDisabled={send.maxDisabled}
      maxDisabledReason={send.maxDisabledReason}
      insufficient={insufficient || send.flow.preparedFeeUnaffordable}
      insufficientSymbol={send.flow.reviewBalanceSymbol}
      confirmDisabled={
        insufficient ||
        send.flow.preparedFeeUnaffordable ||
        Boolean(send.gasBalanceNotice) ||
        !quoteAccepted ||
        Boolean(quoteAcceptanceLabel)
      }
      submissionTitle={stationSubmission?.submissionTitle}
      submissionDescription={stationSubmission?.submissionDescription}
      recipientLabel="NEAR Confidential"
      sourceBadge="Public"
      sourceAccountName={send.sourceAccountName}
      sourceTransferDetails={send.sourceTransferDetails}
      destinationDetails={send.destinationDetails}
      approvalDetails={send.approvalDetails}
      quoteError={send.inputQuoteError}
      canGetQuote={send.canGetQuote}
      providerName={quote?.router}
      inputSourceBadge={send.inputSourceBadge}
      quoteFee={
        tokenIn && send.formAppFee ? (
          <QuoteFeeAmount
            sourceAmountRaw={send.formAppFee.sourceAmountRaw}
            decimals={tokenIn.decimals}
            symbol={tokenIn.symbol}
            bps={send.formAppFee.bps}
          />
        ) : undefined
      }
    />
  )
}
