import { LockedQuoteShell } from '@/popup/pages/transactions/locked-page/components/shell'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import {
  createGasStationPreview,
  GasStationNetworkFee,
  gasStationSubmissionCopy
} from '@/popup/pages/gas-station/gas-panel'
import { swapFormEvmTierPreviews } from '@/popup/services/swap-form-network-fee'
import { loadQuoteDepositEvmFeePreviews } from '@/popup/services/quote-deposit-transfer-client'
import { useLockedQuoteStore } from '@/popup/pages/transactions/locked-page/store'
import { useSettingsStore } from '@/store/settings-store'
import { useTranslation } from '@/i18n'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { QuoteTermsChange } from '@/popup/services/quote-review'
import type { usePublicPrivacySend } from '@/popup/pages/send/hooks/use-public-privacy-send'

function PrivacySendFeeControl({
  send,
  review
}: {
  readonly send: ReturnType<typeof usePublicPrivacySend>
  readonly review: boolean
}) {
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const preparedTransfer = useLockedQuoteStore(state => state.preparedTransfer)
  if (send.flow.swap.isZecSource) {
    return send.flow.feeEstimate.fastAvailable ? (
      <NetworkFeeTierPicker
        chainFamily="zcash"
        tier={send.feeTier === 'low' ? 'standard' : send.feeTier}
        onTierChange={setFeeTier}
        feeByTier={send.flow.feeEstimate.feeByTier}
        loadingByTier={send.flow.feeEstimate.loadingByTier}
        loading={send.flow.feeEstimate.loading || send.formFee.loading}
        hideLabel
      />
    ) : send.sourceNetworkFee ? (
      <span>
        {send.sourceNetworkFee.amount} {send.sourceNetworkFee.symbol}
      </span>
    ) : null
  }
  const source = send.flow.walletOwnedSource
  const evm = send.formFee.evm
  const feeSelection = send.formFeeEdit?.selection ??
    send.flow.reviewedFeeSelection ??
    evm?.feeSelection ?? { kind: 'tier' as const, tier: send.feeTier }
  const applyTier = (tier: NetworkFeeTier) => {
    if (review) {
      if (tier !== 'low') setFeeTier(tier)
      void send.flow.review({ feeTier: tier })
      return
    }
    send.selectFormFee({ kind: 'tier', tier })
  }
  const applySelection = (selection: typeof feeSelection) => {
    if (review) {
      void send.flow.review({ feeEdit: { approval: false, selection } })
      return
    }
    send.selectFormFee(selection)
  }
  if (
    send.flow.gasStationSupported &&
    source &&
    (source.family === 'evm' || source.family === 'near')
  ) {
    return (
      <GasStationNetworkFee
        preview={createGasStationPreview({
          walletId: send.walletId,
          accountId: send.accountId,
          networkMode: send.currentNetwork,
          chainId: source.chain.chain.id,
          feeSelection,
          feePreview: {
            amountRaw:
              source.family === 'near'
                ? (send.formFee.near?.amountRaw ?? null)
                : (evm?.amountRaw ?? null),
            fundingAmountRaw:
              source.family === 'near' ? send.previewFormNearFundingAmount : undefined,
            loading: review ? false : send.formFee.loading,
            details: source.family === 'evm' ? (evm?.feeEstimate ?? null) : null
          },
          nativeDecimals: source.networkFeeAsset.metadata.decimals,
          nativeSymbol: source.networkFeeAsset.metadata.symbol,
          payer: send.flow.gas.payer,
          onPayerChange: send.flow.gas.setPayer,
          onSelectSpeed: applyTier,
          onFeeSelectionChange: applySelection
        })}
        amount={send.sourceNetworkFee?.amount}
        symbol={send.sourceNetworkFee?.symbol ?? source.networkFeeAsset.metadata.symbol}
        usd={send.stationFee.displayUsd}
        feeSelection={feeSelection}
        details={source.family === 'evm' ? (evm?.feeEstimate ?? null) : null}
        loading={review ? false : send.formFee.loading}
        onTierChange={applyTier}
        onSelectionChange={applySelection}
        loadTierPreviews={
          source.family === 'evm' && evm
            ? () =>
                review && preparedTransfer?.family === 'evm'
                  ? loadQuoteDepositEvmFeePreviews(
                      preparedTransfer,
                      'main',
                      send.flow.reviewedFeeTier ?? send.feeTier
                    )
                  : Promise.resolve(
                      swapFormEvmTierPreviews(
                        evm,
                        source.networkFeeAsset.metadata.decimals,
                        source.networkFeeAsset.metadata.symbol,
                        feeSelection.kind === 'tier' ? feeSelection.tier : undefined
                      )
                    )
            : undefined
        }
      />
    )
  }
  if (evm && source?.family === 'evm') {
    return (
      <NetworkFeeTierPicker
        chainFamily="evm"
        tier={send.feeTier}
        selection={feeSelection.kind === 'tier' ? undefined : feeSelection}
        feeModel={evm.feeEstimate.transactionType === 'legacy' ? 'legacy' : 'eip1559'}
        amount={evm.amount}
        symbol={evm.symbol}
        customDefaults={{
          gasLimit: evm.feeEstimate.gasLimit,
          maxFeePerGasWei: evm.feeEstimate.maxFeePerGasWei,
          maxPriorityFeePerGasWei: evm.feeEstimate.maxPriorityFeePerGasWei,
          gasPriceWei: evm.feeEstimate.gasPriceWei ?? null
        }}
        disabled={send.formFee.loading}
        onTierChange={applyTier}
        onSelectionChange={applySelection}
        loadTierPreviews={() =>
          Promise.resolve(
            swapFormEvmTierPreviews(
              evm,
              source.networkFeeAsset.metadata.decimals,
              source.networkFeeAsset.metadata.symbol,
              send.feeTier
            )
          )
        }
      />
    )
  }
  if (!send.sourceNetworkFee) return null
  return (
    <span>
      {send.sourceNetworkFee.amount} {send.sourceNetworkFee.symbol}
    </span>
  )
}

export function PublicPrivacySendShell({
  send,
  onBack,
  onReview,
  onConfirm,
  onContinueApproval,
  onAmountChange,
  onMaxClick,
  onRecipientChange,
  quoteExpired,
  quoteAccepted,
  quoteAcceptanceLabel,
  quoteChanges,
  onAccept
}: {
  readonly send: ReturnType<typeof usePublicPrivacySend>
  readonly onBack: () => void
  readonly onReview: () => void
  readonly onConfirm: () => void
  readonly onContinueApproval: () => void
  readonly onAmountChange: (value: string) => void
  readonly onMaxClick: () => void
  readonly onRecipientChange: (value: string) => void
  readonly quoteExpired: boolean
  readonly quoteAccepted: boolean
  readonly quoteAcceptanceLabel?: string
  readonly quoteChanges: readonly QuoteTermsChange[]
  readonly onAccept: () => void
}) {
  const { t } = useTranslation()
  const insufficient = useLockedQuoteStore(state => state.insufficient)
  const viewStep = useLockedQuoteStore(state => state.viewStep)
  const tokenIn = useLockedQuoteStore(state => state.tokenIn)
  const quote = useLockedQuoteStore(state => state.quote)
  const stationSubmission = gasStationSubmissionCopy(
    send.flow.gas.fundingPhase,
    send.flow.gas.fundingStatus,
    t
  )
  return (
    <LockedQuoteShell
      title="Send"
      customRecipient
      onBack={onBack}
      onApprovalClose={() => send.flow.returnToInput()}
      inputHeaderRight={
        viewStep === 'input' ? (
          <SwapSettingsButton disabled={send.flow.swap.isQuoting} onChange={send.flow.retryQuote} />
        ) : undefined
      }
      onReview={onReview}
      onConfirm={onConfirm}
      onContinueApproval={onContinueApproval}
      onAmountChange={onAmountChange}
      onMaxClick={onMaxClick}
      onRecipientChange={onRecipientChange}
      quoteExpired={quoteExpired}
      quoteAccepted={quoteAccepted}
      quoteAcceptanceLabel={quoteAcceptanceLabel}
      quoteChanges={quoteChanges}
      onAccept={onAccept}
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
