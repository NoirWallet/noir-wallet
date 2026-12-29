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
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  formTierLoader,
  reviewFeeControls,
  swapFeeControls
} from '@/services/swap/swap-fee-workflow'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import {
  LockedQuoteApprovalStatus,
  showsLockedQuoteApproval
} from '@/popup/pages/transactions/locked-page/components/approval-status'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import {
  createGasStationPreview,
  GasStationNetworkFee,
  gasStationSubmissionCopy
} from '@/popup/pages/gas-station/gas-panel'
import { formatSymbol } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import type { NetworkFeeTier } from '@/core/transactions/domain'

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

function CrossChainNetworkFee({ send }: { readonly send: ReturnType<typeof useCrossChainSend> }) {
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  if (send.flow.swap.isZecSource) {
    return send.flow.feeEstimate.fastAvailable ? (
      <NetworkFeeTierPicker
        chainFamily="zcash"
        tier={send.zcashFeeTier}
        onTierChange={setFeeTier}
        feeByTier={send.flow.feeEstimate.feeByTier}
        loadingByTier={send.flow.feeEstimate.loadingByTier}
        loading={
          send.flow.feeEstimate.loading || !send.state.depositAddress || send.formFee.loading
        }
        hideLabel
      />
    ) : undefined
  }
  if (send.formFee.loading && !send.sourceNetworkFee) {
    return <span className="inline-block h-4 w-24 animate-pulse rounded bg-card" />
  }
  const { gas: evm, controls, funding } = send.fees
  const preview = send.formFee.preview
  const source = send.flow.walletOwnedSource
  const feeSelection = send.formFeeEdit?.selection ??
    evm?.feeSelection ?? { kind: 'tier' as const, tier: send.feeTier }
  const formFeeDetails = evm
    ? {
        gasLimit: evm.feeEstimate.gasLimit,
        maxFeePerGasWei: evm.feeEstimate.maxFeePerGasWei,
        maxPriorityFeePerGasWei: evm.feeEstimate.maxPriorityFeePerGasWei,
        gasPriceWei: evm.feeEstimate.gasPriceWei ?? null,
        transactionType:
          evm.feeEstimate.transactionType === 'legacy' ? ('legacy' as const) : ('eip1559' as const),
        ...(evm.feeEstimate.l1FeeWei ? { l1FeeWei: evm.feeEstimate.l1FeeWei } : {})
      }
    : null
  if (evm && source && controls.picker) {
    if (send.flow.gasStationSupported) {
      return (
        <GasStationNetworkFee
          preview={createGasStationPreview({
            walletId: send.walletId,
            accountId: send.accountId,
            networkMode: currentNetwork,
            chainId: source.chain.chain.id,
            feeSelection,
            feePreview: {
              amountRaw: evm.amountRaw,
              loading: send.formFee.loading,
              details: formFeeDetails
            },
            nativeDecimals: source.networkFeeAsset.metadata.decimals,
            nativeSymbol: source.networkFeeAsset.metadata.symbol,
            payer: send.flow.gas.payer,
            onPayerChange: send.flow.gas.setPayer,
            onSelectSpeed: tier => send.selectFormFee({ kind: 'tier', tier }),
            onFeeSelectionChange: send.selectFormFee
          })}
          amount={evm.amount}
          symbol={evm.symbol}
          usd={send.stationFee.displayUsd}
          feeSelection={feeSelection}
          details={formFeeDetails}
          loading={send.formFee.loading}
          onTierChange={tier => send.selectFormFee({ kind: 'tier', tier })}
          onSelectionChange={send.selectFormFee}
          loadTierPreviews={formTierLoader(
            evm,
            source,
            feeSelection.kind === 'tier' ? feeSelection.tier : undefined
          )}
        />
      )
    }
    return (
      <NetworkFeeTierPicker
        chainFamily={controls.picker}
        tier={send.feeTier}
        selection={
          send.formFeeEdit?.selection.kind === 'custom' ? send.formFeeEdit.selection : undefined
        }
        feeModel={formFeeDetails?.transactionType ?? 'eip1559'}
        amount={evm.amount}
        symbol={evm.symbol}
        customDefaults={formFeeDetails}
        disabled={send.formFee.loading}
        onTierChange={tier => send.selectFormFee({ kind: 'tier', tier })}
        onSelectionChange={send.selectFormFee}
        loadTierPreviews={formTierLoader(evm, source, send.feeTier)}
      />
    )
  }
  if (preview && controls.picker && !controls.customGas) {
    return (
      <NetworkFeeTierPicker
        chainFamily={controls.picker}
        tier={send.feeTier}
        amount={preview.amount}
        symbol={preview.symbol}
        disabled={send.formFee.loading}
        onTierChange={tier => send.selectFormFee({ kind: 'tier', tier })}
      />
    )
  }
  if (preview?.kind === 'batch' && source && controls.gasStation && send.flow.gasStationSupported) {
    return (
      <GasStationNetworkFee
        preview={createGasStationPreview({
          walletId: send.walletId,
          accountId: send.accountId,
          networkMode: currentNetwork,
          chainId: source.chain.chain.id,
          feeSelection,
          feePreview: {
            amountRaw: preview.amountRaw,
            fundingAmountRaw: funding,
            loading: send.formFee.loading,
            details: null
          },
          nativeDecimals: source.networkFeeAsset.metadata.decimals,
          nativeSymbol: source.networkFeeAsset.metadata.symbol,
          payer: send.flow.gas.payer,
          onPayerChange: send.flow.gas.setPayer,
          onSelectSpeed: () => undefined,
          onFeeSelectionChange: () => undefined
        })}
        usd={send.stationFee.displayUsd}
        loading={send.formFee.loading}
        feeSelection={feeSelection}
      />
    )
  }
  if (!send.sourceNetworkFee) return undefined
  return (
    <span>
      {send.sourceNetworkFee.amount} {send.sourceNetworkFee.symbol}
    </span>
  )
}

function CrossChainReviewFeeControl({
  send
}: {
  readonly send: ReturnType<typeof useCrossChainSend>
}) {
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const prepared = send.state.preparedTransfer
  const sourceNetworkFee = send.sourceNetworkFee
  const source = send.flow.walletOwnedSource
  if (!sourceNetworkFee) return null
  const tier = send.flow.reviewedFeeTier ?? send.feeTier
  const { picker, details, amountRaw, loadTierPreviews } = reviewFeeControls(prepared, tier)
  const feeSelection = send.flow.reviewedFeeSelection ?? { kind: 'tier' as const, tier }
  const applyTier = (next: NetworkFeeTier) => {
    if (next !== 'low') setFeeTier(next)
    void send.flow.review({ feeTier: next })
  }
  const applySelection = (selection: EvmFeeSelection) => {
    void send.flow.review({ feeEdit: { approval: send.state.pendingApproval !== null, selection } })
  }
  const feeProps = {
    amount: sourceNetworkFee.amount,
    symbol: sourceNetworkFee.symbol,
    onTierChange: applyTier,
    onSelectionChange: details ? applySelection : undefined,
    loadTierPreviews
  }
  if (send.flow.gasStationSupported && source && send.fees.controls.gasStation) {
    const batch =
      send.state.signingReview?.kind === 'batch' ? send.state.signingReview.review : null
    return (
      <GasStationNetworkFee
        {...feeProps}
        preview={createGasStationPreview({
          walletId: send.walletId,
          accountId: send.accountId,
          networkMode: currentNetwork,
          chainId: source.chain.chain.id,
          feeSelection,
          feePreview: {
            amountRaw: batch?.networkFeeYocto ?? amountRaw ?? send.fees.gas?.amountRaw ?? null,
            fundingAmountRaw: batch ? send.fees.funding : undefined,
            loading: send.state.preparing,
            details: details ?? null
          },
          nativeDecimals: source.networkFeeAsset.metadata.decimals,
          nativeSymbol: source.networkFeeAsset.metadata.symbol,
          payer: send.flow.gas.payer,
          onPayerChange: send.flow.gas.setPayer,
          onSelectSpeed: applyTier,
          onFeeSelectionChange: applySelection
        })}
        usd={send.stationFee.displayUsd}
        feeSelection={feeSelection}
        details={details ?? null}
        loading={send.state.preparing}
      />
    )
  }
  if (!picker) return null
  return (
    <NetworkFeeTierPicker
      {...feeProps}
      chainFamily={picker}
      tier={tier}
      selection={details ? send.flow.reviewedFeeSelection : undefined}
      feeModel={details?.transactionType ?? 'eip1559'}
      customDefaults={details}
      disabled={send.state.sending || send.state.preparing}
    />
  )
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
        <PageHeader title="Cross-chain Send" showBack onBack={returnToInput} />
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
              <CrossChainReviewFeeControl send={send} />
            ) : undefined
          }
          executionTarget={send.executionTarget}
          approval={send.state.pendingApproval?.approval}
          isPreparingReview={send.state.preparing}
          isSending={send.state.sending}
          submitting={send.state.sending}
          submissionTitle={stationSubmission?.submissionTitle}
          submissionDescription={stationSubmission?.submissionDescription}
          cancelDisabled={false}
          reviewedQuoteReady={send.reviewedQuoteReady}
          quoteExpired={send.flow.quoteExpired}
          quoteAcceptanceLabel={send.flow.quoteAcceptanceLabel}
          quoteChanges={
            <QuoteReviewChanges changes={send.flow.quoteChanges} output={send.state.tokenOut} />
          }
          transferPreparationError={send.state.preparationError}
          insufficientFunds={send.state.insufficient || send.flow.preparedFeeUnaffordable}
          insufficientSymbol={send.flow.reviewBalanceSymbol}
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
        catalogError={send.flow.swap.catalogError && !send.state.tokenIn}
        sourceAssetsLoading={send.flow.swap.areTokensLoading && !send.state.tokenIn}
        destinationAssetsLoading={send.flow.swap.destinationTokensLoading && !send.state.tokenOut}
        hasInsufficientFunds={send.state.insufficient}
        maxDisabled={send.maxDisabled}
        maxDisabledReason={send.maxDisabledReason}
        canGetQuote={send.state.canGetQuote && !send.recipientError && !send.gasBalanceNotice}
        actionLoading={send.state.preparing || send.formFee.loading}
        onAmountChange={value => send.flow.swap.updateAmountIn(value)}
        onMaxClick={() => {
          send.setFeeCoverage('deduct')
          send.flow.maximum.selectMaximum()
        }}
        onRecipientChange={send.flow.onRecipientAddressChange}
        onSelectRecipient={send.recipientNetworkSupported ? send.selectRecipient : undefined}
        onRetryCatalog={send.retryCatalog}
        onRetryQuote={send.onRetryQuote}
        onReview={() => {
          void send.flow.review(
            send.formFeeEdit
              ? { feeTier: send.feeTier, feeEdit: send.formFeeEdit }
              : { feeTier: send.feeTier }
          )
        }}
        networkFee={<CrossChainNetworkFee send={send} />}
        networkFeeNotice={
          send.gasBalanceNotice || send.formFee.error
            ? { message: send.gasBalanceNotice ?? send.formFee.error!, tone: 'warning' }
            : null
        }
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
