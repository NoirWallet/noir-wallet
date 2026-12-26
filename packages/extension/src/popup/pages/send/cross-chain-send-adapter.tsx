import { useTranslation } from '@/i18n'
import { CrossChainSendFormView } from '@/popup/components/transaction/CrossChainSendFormView'
import { CrossChainSendReviewView } from '@/popup/components/transaction/CrossChainSendReviewView'
import type { CrossChainSendDraft } from '@/popup/services/cross-chain-send-assets'
import { useCrossChainSend } from '@/popup/pages/send/hooks/use-cross-chain-send'
import { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'
import { PageHeader } from '@/popup/components/common/PageHeader'
import {
  sendModeLabels,
  TransactionModeDropdown
} from '@/popup/components/transaction/TransactionModeDropdown'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { loadQuoteDepositEvmFeePreviews } from '@/popup/services/quote-deposit-transfer-client'
import { swapFormEvmTierPreviews } from '@/popup/services/swap-form-network-fee'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { SwapApprovalSubmittedView } from '@/popup/components/transaction/SwapApprovalSubmittedView'
import { SwapStatusDisplay } from '@/popup/components/swap/SwapStatus'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import {
  createGasStationPreview,
  GasStationNetworkFee,
  gasStationSubmissionCopy
} from '@/popup/pages/gas-station/gas-panel'
import { homeActivityPath } from '@/lib/wallet-entry'
import { formatSymbol, getChainFromAssetId } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { useNavigate } from '@/popup/provider/Router'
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
  const evm = send.previewFormEvmFee ?? send.formFee.evm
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
  if (evm && source?.family === 'evm') {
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
          loadTierPreviews={() =>
            Promise.resolve(
              swapFormEvmTierPreviews(
                evm,
                source.networkFeeAsset.metadata.decimals,
                source.networkFeeAsset.metadata.symbol,
                feeSelection.kind === 'tier' ? feeSelection.tier : undefined
              )
            )
          }
        />
      )
    }
    return (
      <NetworkFeeTierPicker
        chainFamily="evm"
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
  if (send.formFee.bitcoin) {
    return (
      <NetworkFeeTierPicker
        chainFamily="bitcoin"
        tier={send.feeTier}
        amount={send.formFee.bitcoin.amount}
        symbol={send.formFee.bitcoin.symbol}
        disabled={send.formFee.loading}
        onTierChange={tier => send.selectFormFee({ kind: 'tier', tier })}
      />
    )
  }
  if (send.formFee.near && source?.family === 'near' && send.flow.gasStationSupported) {
    return (
      <GasStationNetworkFee
        preview={createGasStationPreview({
          walletId: send.walletId,
          accountId: send.accountId,
          networkMode: currentNetwork,
          chainId: source.chain.chain.id,
          feeSelection,
          feePreview: {
            amountRaw: send.formFee.near.amountRaw,
            fundingAmountRaw: send.previewFormNearFundingAmount,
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
  if (
    send.flow.gasStationSupported &&
    source &&
    (source.family === 'evm' || source.family === 'near')
  ) {
    const evmFeeFields =
      prepared?.family === 'evm' && prepared.review.review.summary.schema === 'evm.transaction.v1'
        ? {
            gasLimit: prepared.review.review.summary.fields.gasLimit,
            maxFeePerGasWei: prepared.review.review.summary.fields.maxFeePerGasWei ?? null,
            maxPriorityFeePerGasWei:
              prepared.review.review.summary.fields.maxPriorityFeePerGasWei ?? null,
            gasPriceWei: prepared.review.review.summary.fields.gasPriceWei,
            transactionType:
              prepared.review.review.summary.fields.transactionType === 'legacy'
                ? ('legacy' as const)
                : ('eip1559' as const)
          }
        : undefined
    const feeSelection =
      send.flow.reviewedFeeSelection ??
      (send.flow.reviewedFeeTier
        ? { kind: 'tier' as const, tier: send.flow.reviewedFeeTier }
        : { kind: 'tier' as const, tier: send.feeTier })
    const reviewingApproval = send.state.pendingApproval !== null
    return (
      <GasStationNetworkFee
        preview={createGasStationPreview({
          walletId: send.walletId,
          accountId: send.accountId,
          networkMode: currentNetwork,
          chainId: source.chain.chain.id,
          feeSelection,
          feePreview: {
            amountRaw:
              source.family === 'near' && send.state.signingReview?.kind === 'batch'
                ? send.state.signingReview.review.networkFeeYocto
                : prepared?.family === 'evm' &&
                    prepared.review.review.summary.schema === 'evm.transaction.v1'
                  ? prepared.review.review.summary.fields.maximumFeeWei
                  : (send.previewFormEvmFee?.amountRaw ?? null),
            fundingAmountRaw:
              source.family === 'near' && send.state.signingReview?.kind === 'batch'
                ? send.previewFormNearFundingAmount
                : undefined,
            loading: send.state.preparing,
            details: evmFeeFields ?? null
          },
          nativeDecimals: source.networkFeeAsset.metadata.decimals,
          nativeSymbol: source.networkFeeAsset.metadata.symbol,
          payer: send.flow.gas.payer,
          onPayerChange: send.flow.gas.setPayer,
          onSelectSpeed: tier => {
            if (tier !== 'low') setFeeTier(tier)
            void send.flow.review({ feeTier: tier })
          },
          onFeeSelectionChange: selection => {
            void send.flow.review({
              feeEdit: { approval: reviewingApproval, selection }
            })
          }
        })}
        amount={sourceNetworkFee.amount}
        symbol={sourceNetworkFee.symbol}
        usd={send.stationFee.displayUsd}
        feeSelection={feeSelection}
        details={evmFeeFields ?? null}
        loading={send.state.preparing}
        onTierChange={(tier: NetworkFeeTier) => {
          if (tier !== 'low') setFeeTier(tier)
          void send.flow.review({ feeTier: tier })
        }}
        loadTierPreviews={
          prepared?.family === 'evm'
            ? () =>
                loadQuoteDepositEvmFeePreviews(
                  prepared,
                  'main',
                  send.flow.reviewedFeeTier ?? send.feeTier
                )
            : undefined
        }
        onSelectionChange={
          evmFeeFields
            ? selection => {
                void send.flow.review({
                  feeEdit: { approval: reviewingApproval, selection }
                })
              }
            : undefined
        }
      />
    )
  }
  // Zcash, NEAR, and Solana reviews show the prepared amount. EVM and Bitcoin
  // expose the same fee-tier controls the previous cross-chain review used.
  if (prepared?.family !== 'evm' && prepared?.family !== 'bitcoin') return null
  const evmFeeFields =
    prepared.family === 'evm' && prepared.review.review.summary.schema === 'evm.transaction.v1'
      ? prepared.review.review.summary.fields
      : undefined
  const reviewingApproval = send.state.pendingApproval !== null
  return (
    <NetworkFeeTierPicker
      chainFamily={prepared.family === 'bitcoin' ? 'bitcoin' : 'evm'}
      tier={send.flow.reviewedFeeTier ?? send.feeTier}
      selection={evmFeeFields ? send.flow.reviewedFeeSelection : undefined}
      feeModel={evmFeeFields?.transactionType === 'legacy' ? 'legacy' : 'eip1559'}
      amount={sourceNetworkFee.amount}
      symbol={sourceNetworkFee.symbol}
      onTierChange={(tier: NetworkFeeTier) => {
        if (tier !== 'low') setFeeTier(tier)
        void send.flow.review({ feeTier: tier })
      }}
      loadTierPreviews={
        prepared.family === 'evm'
          ? () =>
              loadQuoteDepositEvmFeePreviews(
                prepared,
                'main',
                send.flow.reviewedFeeTier ?? send.feeTier
              )
          : undefined
      }
      onSelectionChange={
        evmFeeFields
          ? selection => {
              void send.flow.review({
                feeEdit: { approval: reviewingApproval, selection }
              })
            }
          : undefined
      }
      customDefaults={
        evmFeeFields
          ? {
              gasLimit: evmFeeFields.gasLimit,
              maxFeePerGasWei: evmFeeFields.maxFeePerGasWei ?? null,
              maxPriorityFeePerGasWei: evmFeeFields.maxPriorityFeePerGasWei ?? null,
              gasPriceWei: evmFeeFields.gasPriceWei
            }
          : undefined
      }
      disabled={send.state.sending || send.state.preparing}
    />
  )
}

export function CrossChainSendAdapter(options: CrossChainSendOptions) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const send = useCrossChainSend(options)
  const approval = useLockedQuoteApproval(send.flow)
  const returnToInput = () => send.flow.returnToInput()

  if (
    send.state.viewStep === 'approval-pending' &&
    send.state.combinedProgress &&
    send.state.tokenIn &&
    send.state.tokenOut
  ) {
    const combined = send.state.combinedProgress
    const broadcast = combined.status === 'broadcast' ? combined : null
    const beforeSubmission =
      combined.status === 'broadcast'
        ? undefined
        : combined.status === 'approval-failed'
          ? {
              kind: 'approval-failed' as const,
              error: combined.message ?? t('swap.approveAgain'),
              onEdit: returnToInput
            }
          : combined.status === 'review-required'
            ? {
                kind: 'review-required' as const,
                error: combined.message ?? t('swap.checkDetails'),
                continueDisabled: send.state.preparing,
                onContinue: () => {
                  void send.flow.review()
                }
              }
            : send.state.approvalError
              ? {
                  kind: 'retry' as const,
                  error: send.state.approvalError,
                  onEdit: returnToInput,
                  disabled: send.state.preparing,
                  onRetry: () => {
                    void approval.continueAfterApproval()
                  }
                }
              : { kind: 'submitting' as const }
    return (
      <div className="page-container">
        <SwapStatusDisplay
          network={currentNetwork}
          status={null}
          actionName="Cross-chain Send"
          tokenInSymbol={send.state.tokenIn.symbol}
          tokenOutSymbol={formatSwapReceiveSymbol(send.state.tokenOut)}
          amountIn={send.state.amountIn}
          amountOut={send.state.amountOut}
          originChain={
            send.state.tokenIn.blockchain || getChainFromAssetId(send.state.tokenIn.assetId)
          }
          destinationChain={send.state.tokenOut.blockchain}
          originTxHash={broadcast?.swapHash}
          router={send.state.review?.router}
          beforeSubmission={beforeSubmission}
          onClose={broadcast ? options.onBack : returnToInput}
          onViewActivity={() =>
            navigate(homeActivityPath('public', broadcast?.swapId ?? combined.approvalId))
          }
        />
      </div>
    )
  }

  if (
    send.state.viewStep === 'approval-pending' &&
    send.state.submittedApproval &&
    send.state.tokenIn
  ) {
    return (
      <div className="page-container">
        <PageHeader title={t('swap.tokenApproval')} />
        <SwapApprovalSubmittedView
          approval={send.state.submittedApproval}
          token={send.state.tokenIn}
          network={currentNetwork}
          isSend
          error={send.state.approvalError}
          loading={send.state.preparing}
          disabled={send.state.preparing}
          awaitingHardwareSignature={
            send.state.submittedApproval.awaitingHardwareSignature === true
          }
          onContinue={() => {
            void approval.continueAfterApproval()
          }}
          onOpenActivity={() =>
            navigate(homeActivityPath('public', send.state.submittedApproval!.graph.root.id))
          }
        />
      </div>
    )
  }

  if (send.state.viewStep === 'approval-pending' && send.state.tokenIn && send.state.tokenOut) {
    return (
      <div className="page-container">
        <SwapStatusDisplay
          network={currentNetwork}
          status={null}
          actionName="Cross-chain Send"
          tokenInSymbol={send.state.tokenIn.symbol}
          tokenOutSymbol={send.state.tokenOut.symbol}
          amountIn={send.state.amountIn}
          amountOut={send.state.amountOut}
          originChain={
            send.state.tokenIn.blockchain || getChainFromAssetId(send.state.tokenIn.assetId)
          }
          destinationChain={send.state.tokenOut.blockchain}
          router={send.state.review?.router}
          beforeSubmission={{ kind: 'submitting' }}
          onClose={returnToInput}
          onViewActivity={() => navigate(homeActivityPath('public'))}
        />
      </div>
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
            send.state.preparedTransfer?.family === 'evm' ||
            send.state.preparedTransfer?.family === 'bitcoin' ? (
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
        amount={send.state.amountIn || options.draft.amount}
        estimatedOut={send.state.amountOut}
        payAtMost={send.payAtMost}
        routeCost={send.formRouteCost}
        appFee={send.formAppFee}
        providerName={send.activeQuote?.router}
        routerName={send.activeQuote?.routerName}
        recipient={send.state.recipientAddress || options.draft.recipient}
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
        onRecipientChange={value => send.flow.swap.setRecipientAddress(value)}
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
