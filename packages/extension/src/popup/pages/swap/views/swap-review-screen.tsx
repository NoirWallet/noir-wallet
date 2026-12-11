import {
  detectAddressType,
  formatChainName,
  formatInsufficientBalance,
  formatSymbol
} from '@/lib/format'
import { quoteReviewPrimaryAction } from '@/popup/pages/swap/model/quote-review'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { SwapReviewView } from './swap-review-view'
import { CrossChainSendReviewView } from '../../../components/transaction/CrossChainSendReviewView'
import { calculateSwapPriceImpact, formatSwapReviewFiat } from '@/popup/pages/swap/model/estimate'
import { getCrossChainSendRouteCost } from '@/popup/services/cross-chain-send-assets'
import { TransactionNotice } from '../../../components/transaction/TransactionNotice'
import { AmountDisplay } from '../../../components/common/AmountDisplay'
import { QuoteFeeAmount } from '../../../components/transaction/QuoteFeeAmount'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { TransactionReviewView } from '@/popup/components/transaction/TransactionReviewView'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import {
  getNearBatchNetworkFee,
  getPreparedSwapNetworkFee,
  isValidSwapZcashRecipient,
  resolveSwapSourceExecutionTarget
} from '@/popup/pages/swap/model/page-model'
import { useSettingsStore } from '@/store/settings-store'
import { readSwapPageRefs, readSwapPageView } from '../swap-page-store'
import type { SwapPageSources } from '../types'

export function renderSwapReview({ actions, quote, session }: SwapPageSources) {
  const setFeeTier = useSettingsStore.getState().setFeeTier
  const {
    crossChainSendRequested,
    currentNetwork,
    destinationMode,
    executionSourceMode,
    feeTier,
    fundingSource,
    handleNativeNearIntentsQuoteExpiry,
    hasInsufficientFunds,
    isPreparingReview,
    isPrivateFunding,
    isSending,
    networkFeeTier,
    pendingRheaEvmAfterApproval,
    preparedQuoteTransfer,
    privateBalanceTransferRequested,
    privateTransferRequested,
    publicPrivacySendRequested,
    quoteResult,
    requiresRecipientAddress,
    reviewLiveQuote,
    rheaReview,
    rheaSigningReview,
    nativeNearIntentsRoute,
    shieldNativeZecSwap,
    swap,
    transferPreparationError,
    viewStep,
    walletDestinationTarget
  } = readSwapPageView()
  const {
    acceptQuoteReview,
    accountDisplayName,
    balanceAction,
    currentAccount,
    displayedFeeByTier,
    displayedFeeLoading,
    displayedFeeLoadingByTier,
    feeEstimate,
    isQuoteReviewAccepted,
    isZecDestination,
    preparedFeeUnaffordable,
    privateBalanceTransferReview,
    refreshedNativeFeeScope,
    reviewBalanceSymbol,
    selectedFee,
    walletOwnedSource,
    zcashSyncActionStatus,
    zecDestinationType
  } = session
  const {
    acceptRheaQuote,
    handleConfirmSwap,
    handleReturnToInput,
    nativeReview,
    nativeReviewScope,
    nativeReviewStatus,
    returnFromPublicPrivacySend,
    reviewExpired,
    rheaQuoteAccepted,
    rheaReviewMatchesRequest,
    rheaReviewStatus
  } = actions
  const { loadSourceFeeTierPreviews, reviewedEvmFeeSelection, reviewingApproval } = quote
  const { reviewAfterQuoteRefresh } = readSwapPageRefs()
  if (viewStep === 'review' && nativeNearIntentsRoute && swap.tokenIn && swap.tokenOut) {
    const review = nativeReview
    const confidential = shieldNativeZecSwap
    return (
      <SwapReviewView
        tokenIn={swap.tokenIn}
        tokenOut={swap.tokenOut}
        amountIn={swap.amountIn}
        amountOut={
          review
            ? formatBaseUnitDecimalAmount(review.expectedOutputRaw, swap.tokenOut.decimals)
            : ''
        }
        minAmountOut={review?.minimumOutputRaw ?? ''}
        recipient={confidential ? '' : (review?.destination.recipient ?? '')}
        {...(confidential ? { recipientLabel: 'NEAR Confidential account' } : {})}
        sourceAccount={{
          address: currentAccount?.addresses[fundingSource],
          badge: fundingSource === 'shielded' ? 'Shield' : 'Transparent'
        }}
        destinationAccount={
          confidential
            ? { badge: 'Confidential' }
            : {
                name: requiresRecipientAddress ? undefined : accountDisplayName,
                address: review?.destination.recipient,
                badge: requiresRecipientAddress ? undefined : 'Public'
              }
        }
        destinationDetails={
          confidential
            ? { network: 'NEAR Confidential', chainIcon: 'near' }
            : { network: formatChainName(swap.tokenOut.blockchain) }
        }
        fromFiat={swap.fromFiat}
        toFiat={swap.toFiat}
        rate={swap.rate}
        priceImpact={calculateSwapPriceImpact({
          amountIn: swap.amountIn,
          amountOut: swap.amountOut,
          tokenInPrice: swap.tokenInPrice,
          tokenOutPrice: swap.tokenOutPrice
        })}
        slippage={swap.slippage}
        provider={confidential ? 'near-confidential' : 'nearintents'}
        {...(confidential ? {} : { routerName: 'NEAR Intents' })}
        appFee={
          review?.appFeeBps
            ? { sourceAmountRaw: review.amountZats, bps: review.appFeeBps }
            : undefined
        }
        preparationError={
          transferPreparationError ?? (!review && !swap.isQuoting ? swap.quoteError : null)
        }
        onRetryPreparation={handleNativeNearIntentsQuoteExpiry}
        actionStatus={
          refreshedNativeFeeScope &&
          refreshedNativeFeeScope === nativeReviewScope &&
          review &&
          selectedFee.ready &&
          !transferPreparationError && (
            <TransactionNotice
              message="Network fee refreshed. Review and confirm again."
              tone="muted"
              className="mb-2"
            />
          )
        }
        feeTier={feeTier}
        onFeeTierChange={setFeeTier}
        feeByTier={displayedFeeByTier}
        feeLoadingByTier={displayedFeeLoadingByTier}
        feeLoading={displayedFeeLoading}
        feeUnavailable={!selectedFee.ready}
        feeError={feeEstimate.error}
        onRetryFee={feeEstimate.retry}
        fundingSource={fundingSource}
        insufficient={hasInsufficientFunds}
        onRefreshQuote={handleNativeNearIntentsQuoteExpiry}
        quoteExpired={!review && !swap.isQuoting}
        quoteRefreshing={swap.isQuoting}
        quoteAcceptanceLabel={nativeReviewStatus.acceptLabel}
        quoteChanges={
          <QuoteReviewChanges changes={nativeReviewStatus.changes} output={swap.tokenOut} />
        }
        confirmDisabled={
          !review ||
          (!nativeReviewStatus.acceptLabel &&
            !isQuoteReviewAccepted(nativeReviewScope, review.quoteId))
        }
        onAcceptNewPrice={() => {
          if (review && !isSending && !swap.isQuoting)
            acceptQuoteReview(nativeReviewScope, review.quoteId)
        }}
        isLoading={isSending}
        submitting={isSending}
        onCancel={handleReturnToInput}
        onConfirm={() => void handleConfirmSwap()}
      />
    )
  }
  const reviewedQuote = quoteResult
  if (viewStep === 'review' && reviewedQuote && rheaReview && swap.tokenIn && swap.tokenOut) {
    const reviewedAmountIn = formatBaseUnitDecimalAmount(rheaReview.amountIn, swap.tokenIn.decimals)
    const reviewedAmountOut = formatBaseUnitDecimalAmount(
      rheaReview.estimatedOut,
      swap.tokenOut.decimals
    )
    const fromFiat = formatSwapReviewFiat(reviewedAmountIn, swap.tokenInPrice)
    const toFiat = formatSwapReviewFiat(reviewedAmountOut, swap.tokenOutPrice)
    const combinedLimit = pendingRheaEvmAfterApproval?.combined?.limit
    const combinedNetworkFee =
      combinedLimit && preparedQuoteTransfer?.family === 'evm'
        ? {
            amount: formatBaseUnitAmount(
              (combinedLimit.approvalFeeWei + combinedLimit.swapFeeWei).toString(),
              preparedQuoteTransfer.source.networkFeeAsset.metadata.decimals
            ),
            symbol: preparedQuoteTransfer.source.networkFeeAsset.metadata.symbol
          }
        : undefined
    const refreshingMaximumReview = reviewAfterQuoteRefresh.current !== null
    const minAmountOut = rheaReview.minAmountOut
    const priceImpact = calculateSwapPriceImpact({
      amountIn: swap.amountIn,
      amountOut: swap.amountOut,
      tokenInPrice: swap.tokenInPrice,
      tokenOutPrice: swap.tokenOutPrice
    })
    const quoteChanges = (
      <QuoteReviewChanges
        changes={rheaReviewStatus.changes}
        output={swap.tokenOut}
        source={swap.tokenIn}
      />
    )
    const quoteAcceptanceLabel =
      rheaReviewMatchesRequest &&
      !reviewExpired &&
      !isPreparingReview &&
      !refreshingMaximumReview &&
      !transferPreparationError
        ? rheaReviewStatus.acceptLabel
        : undefined
    const refreshReview = () => void reviewLiveQuote(undefined, true)
    const retryPreparation = () => void reviewLiveQuote(networkFeeTier).catch(() => {})
    const preparedNetworkFee = getPreparedSwapNetworkFee(preparedQuoteTransfer)
    const nearBatchNetworkFee =
      rheaSigningReview?.kind === 'near-transaction-batch' && walletOwnedSource
        ? getNearBatchNetworkFee(rheaSigningReview.review.networkFeeYocto, {
            decimals: walletOwnedSource.networkFeeAsset.metadata.decimals,
            symbol: walletOwnedSource.networkFeeAsset.metadata.symbol
          })
        : null
    const sourceNetworkFee = preparedNetworkFee ?? nearBatchNetworkFee
    const summary = preparedQuoteTransfer?.review.review.summary
    const evmFeeFields = summary?.schema === 'evm.transaction.v1' ? summary.fields : undefined
    const sourceFeeControl =
      sourceNetworkFee &&
      (preparedQuoteTransfer?.family === 'evm' || preparedQuoteTransfer?.family === 'bitcoin') ? (
        <NetworkFeeTierPicker
          chainFamily={preparedQuoteTransfer.family}
          tier={networkFeeTier}
          selection={evmFeeFields ? reviewedEvmFeeSelection : undefined}
          feeModel={evmFeeFields?.transactionType === 'legacy' ? 'legacy' : 'eip1559'}
          amount={sourceNetworkFee.amount}
          symbol={sourceNetworkFee.symbol}
          onTierChange={reviewLiveQuote}
          loadTierPreviews={evmFeeFields ? loadSourceFeeTierPreviews : undefined}
          onSelectionChange={
            evmFeeFields
              ? selection =>
                  reviewLiveQuote(undefined, false, { approval: reviewingApproval, selection })
              : undefined
          }
          customDefaults={
            evmFeeFields && {
              gasLimit: evmFeeFields.gasLimit,
              maxFeePerGasWei: evmFeeFields.maxFeePerGasWei ?? null,
              maxPriorityFeePerGasWei: evmFeeFields.maxPriorityFeePerGasWei ?? null,
              gasPriceWei: evmFeeFields.gasPriceWei
            }
          }
          disabled={isSending || isPreparingReview || refreshingMaximumReview}
        />
      ) : undefined

    if (privateBalanceTransferRequested && walletOwnedSource) {
      const sourceToken = swap.tokenIn
      const transferReview =
        privateBalanceTransferReview?.quoteHandle === rheaReview.quoteHandle &&
        privateBalanceTransferReview.executionId === rheaReview.executionId
          ? privateBalanceTransferReview
          : null
      const reviewRows = [
        {
          label: 'From',
          content: (
            <TransactionReviewParty
              accountName={accountDisplayName}
              domain={isPrivateFunding ? 'public' : 'private'}
              address={walletOwnedSource.refundAddress}
              chain={walletOwnedSource.chain.chain}
            />
          )
        },
        {
          label: 'To',
          content: (
            <TransactionReviewParty
              accountName={accountDisplayName}
              domain={isPrivateFunding ? 'private' : 'public'}
              address={transferReview?.recipient}
              chain={walletDestinationTarget?.chain ?? walletOwnedSource.chain.chain}
            />
          )
        },
        {
          label: 'You receive',
          content: (
            <AmountDisplay
              value={transferReview?.amountOut}
              symbol={formatSymbol(swap.tokenOut.symbol)}
            />
          )
        },
        ...(rheaReview.appFeeBps
          ? [
              {
                label: 'Fee',
                content: (
                  <QuoteFeeAmount
                    sourceAmountRaw={rheaReview.amountIn}
                    decimals={sourceToken.decimals}
                    symbol={sourceToken.symbol}
                    bps={rheaReview.appFeeBps}
                    fallbackAmount={getCrossChainSendRouteCost({
                      source: sourceToken,
                      destination: swap.tokenOut,
                      amountInRaw: rheaReview.amountIn,
                      estimatedOutRaw: rheaReview.estimatedOut
                    })}
                  />
                )
              }
            ]
          : []),
        ...(sourceNetworkFee
          ? [
              {
                label: 'Network fee',
                content: sourceFeeControl ?? (
                  <AmountDisplay
                    value={sourceNetworkFee.amount}
                    symbol={sourceNetworkFee.symbol}
                    profile="fee"
                  />
                )
              }
            ]
          : []),
        ...(pendingRheaEvmAfterApproval
          ? [
              {
                label: 'Approval',
                content: (
                  <AmountDisplay
                    value={formatBaseUnitDecimalAmount(
                      pendingRheaEvmAfterApproval.approval.amountRaw,
                      swap.tokenIn.decimals
                    )}
                    symbol={formatSymbol(swap.tokenIn.symbol)}
                  />
                )
              }
            ]
          : [])
      ]

      return (
        <TransactionReviewView
          title={`Review ${publicPrivacySendRequested ? 'Send' : (balanceAction ?? 'Transfer')}`}
          showTitle={false}
          variant="figma"
          asset={{
            assetId: swap.tokenIn.assetId,
            symbol: formatSymbol(swap.tokenIn.symbol),
            icon: swap.tokenIn.icon ?? swap.tokenIn.coingeckoIcon ?? undefined,
            blockchain: swap.tokenIn.blockchain,
            nativeChain: swap.tokenIn.contractAddress == null ? swap.tokenIn.blockchain : undefined
          }}
          amount={transferReview?.amountIn ?? '—'}
          amountPrefix={publicPrivacySendRequested ? '-' : ''}
          network={walletOwnedSource.chain.chain.displayName}
          rows={reviewRows}
          quoteChanges={quoteChanges}
          error={
            transferPreparationError ? (
              <TransactionNotice message={transferPreparationError} className="mt-3" />
            ) : reviewExpired && !isPreparingReview && !refreshingMaximumReview ? (
              <TransactionNotice message="Quote expired." tone="muted" />
            ) : !transferReview && !isPreparingReview ? (
              <TransactionNotice
                className="mt-3"
                tone="warning"
                message="Transfer review unavailable. Go back and try again."
              />
            ) : hasInsufficientFunds || preparedFeeUnaffordable ? (
              <TransactionNotice
                className="mt-3"
                tone="warning"
                message={formatInsufficientBalance(reviewBalanceSymbol)}
              />
            ) : undefined
          }
          {...quoteReviewPrimaryAction({
            confirmLabel: balanceAction ? `Confirm ${balanceAction}` : 'Confirm',
            onConfirm: handleConfirmSwap,
            confirmDisabled:
              !transferReview ||
              (!quoteAcceptanceLabel && !rheaQuoteAccepted) ||
              hasInsufficientFunds ||
              preparedFeeUnaffordable,
            refresh: transferPreparationError
              ? { onClick: retryPreparation, retry: true }
              : reviewExpired
                ? { onClick: refreshReview }
                : undefined,
            accept: quoteAcceptanceLabel
              ? { label: quoteAcceptanceLabel, onClick: acceptRheaQuote }
              : undefined
          })}
          confirming={isSending || isPreparingReview || refreshingMaximumReview}
          submitting={isSending}
          onCancel={publicPrivacySendRequested ? returnFromPublicPrivacySend : handleReturnToInput}
        />
      )
    }

    if (crossChainSendRequested) {
      const reviewMatchesQuote = rheaReview.quoteHandle === reviewedQuote.quoteHandle
      const reviewedQuoteReady =
        reviewMatchesQuote &&
        rheaReviewMatchesRequest &&
        !isPreparingReview &&
        !refreshingMaximumReview &&
        !reviewExpired &&
        (rheaQuoteAccepted || Boolean(quoteAcceptanceLabel))
      const routeCost = reviewedQuoteReady
        ? getCrossChainSendRouteCost({
            source: swap.tokenIn,
            destination: swap.tokenOut,
            amountInRaw: rheaReview.amountIn,
            estimatedOutRaw: rheaReview.estimatedOut
          })
        : null
      const executionTarget = resolveSwapSourceExecutionTarget({
        review: rheaReview,
        prepared: preparedQuoteTransfer,
        tokenIn: swap.tokenIn,
        approvalPending: Boolean(pendingRheaEvmAfterApproval)
      })
      return (
        <CrossChainSendReviewView
          source={swap.tokenIn}
          destination={swap.tokenOut}
          sourceNetwork={walletOwnedSource?.chain.chain.displayName}
          sourceAddress={walletOwnedSource?.refundAddress}
          sourceAccountName={walletOwnedSource ? accountDisplayName : undefined}
          sourceDomain={
            walletOwnedSource
              ? executionSourceMode === 'private'
                ? 'private'
                : 'public'
              : undefined
          }
          review={rheaReview}
          routeCost={routeCost}
          sourceNetworkFee={sourceNetworkFee}
          combinedNetworkFee={combinedNetworkFee}
          sourceFeeControl={sourceFeeControl}
          executionTarget={executionTarget}
          approval={pendingRheaEvmAfterApproval?.approval}
          isPreparingReview={isPreparingReview || refreshingMaximumReview}
          isSending={isSending}
          reviewedQuoteReady={reviewedQuoteReady}
          quoteExpired={reviewExpired}
          quoteAcceptanceLabel={quoteAcceptanceLabel}
          quoteChanges={quoteChanges}
          transferPreparationError={transferPreparationError}
          insufficientFunds={hasInsufficientFunds || preparedFeeUnaffordable}
          insufficientSymbol={reviewBalanceSymbol}
          onRefresh={refreshReview}
          onAccept={acceptRheaQuote}
          onRetryPreparation={retryPreparation}
          onCancel={handleReturnToInput}
          onConfirm={handleConfirmSwap}
        />
      )
    }

    return (
      <SwapReviewView
        sourceAccount={{
          name: accountDisplayName,
          address: swap.isZecSource
            ? currentAccount?.addresses[fundingSource]
            : walletOwnedSource?.refundAddress,
          badge: swap.isZecSource
            ? fundingSource === 'shielded'
              ? 'Shield'
              : 'Transparent'
            : executionSourceMode === 'private'
              ? 'Incognito'
              : 'Public'
        }}
        destinationAccount={{
          name: requiresRecipientAddress ? undefined : accountDisplayName,
          address: reviewedQuote.recipient,
          badge: requiresRecipientAddress
            ? isZecDestination && isValidSwapZcashRecipient(reviewedQuote.recipient, currentNetwork)
              ? detectAddressType(reviewedQuote.recipient) === 'shielded'
                ? 'Shield'
                : 'Transparent'
              : undefined
            : isZecDestination
              ? zecDestinationType === 'shielded'
                ? 'Shield'
                : 'Transparent'
              : destinationMode === 'private'
                ? 'Incognito'
                : 'Public'
        }}
        rate={swap.rate}
        provider={rheaReview.router}
        routerName={rheaReview.routerName}
        quoteRefreshing={isPreparingReview || refreshingMaximumReview}
        quoteAcceptanceLabel={quoteAcceptanceLabel}
        quoteChanges={quoteChanges}
        confirmDisabled={!quoteAcceptanceLabel && !rheaQuoteAccepted}
        onAcceptNewPrice={acceptRheaQuote}
        onRefreshQuote={refreshReview}
        quoteExpired={reviewExpired}
        sendMethod={publicPrivacySendRequested ? 'NEAR Confidential' : undefined}
        onCancel={publicPrivacySendRequested ? returnFromPublicPrivacySend : handleReturnToInput}
        destinationDetails={
          (crossChainSendRequested || privateTransferRequested) && swap.tokenOut
            ? {
                network: formatChainName(swap.tokenOut.blockchain)
              }
            : undefined
        }
        recipient={reviewedQuote.recipient}
        tokenIn={swap.tokenIn}
        tokenOut={swap.tokenOut}
        amountIn={reviewedAmountIn}
        amountOut={reviewedAmountOut}
        appFee={
          rheaReview.appFeeBps
            ? { sourceAmountRaw: rheaReview.amountIn, bps: rheaReview.appFeeBps }
            : undefined
        }
        minAmountOut={minAmountOut}
        priceImpact={priceImpact}
        fromFiat={fromFiat}
        toFiat={toFiat}
        slippage={swap.slippage}
        onConfirm={handleConfirmSwap}
        isLoading={isSending || isPreparingReview || refreshingMaximumReview}
        submitting={isSending}
        preparationError={transferPreparationError}
        onRetryPreparation={retryPreparation}
        confirmLabel={
          balanceAction
            ? `Confirm ${balanceAction}`
            : rheaSigningReview?.kind === 'evm-signature'
              ? 'Sign Swap Order'
              : isPrivateFunding || privateTransferRequested
                ? 'Confirm'
                : undefined
        }
        feeTier={swap.isZecSource ? feeTier : undefined}
        onFeeTierChange={swap.isZecSource ? setFeeTier : undefined}
        feeByTier={swap.isZecSource ? displayedFeeByTier : undefined}
        feeLoadingByTier={swap.isZecSource ? displayedFeeLoadingByTier : undefined}
        feeLoading={swap.isZecSource ? displayedFeeLoading : undefined}
        feeUnavailable={swap.isZecSource && !selectedFee.ready}
        feeError={swap.isZecSource && feeEstimate.error}
        onRetryFee={() => {
          feeEstimate.retry()
        }}
        fundingSource={swap.isZecSource ? fundingSource : undefined}
        sourceNetworkFee={sourceNetworkFee}
        combinedNetworkFee={combinedNetworkFee}
        sourceFeeControl={sourceFeeControl}
        sourceTransferDetails={
          walletOwnedSource
            ? {
                network: walletOwnedSource.chain.chain.displayName,
                chainIcon: resolveChainIconAlias(
                  walletOwnedSource.chain.chain.family,
                  walletOwnedSource.chain.chain.displayName,
                  walletOwnedSource.chain.chain.id
                ),
                sender: walletOwnedSource.refundAddress,
                executionTarget: resolveSwapSourceExecutionTarget({
                  review: rheaReview,
                  prepared: preparedQuoteTransfer,
                  tokenIn: swap.tokenIn,
                  approvalPending: Boolean(pendingRheaEvmAfterApproval)
                })
              }
            : undefined
        }
        approvalDetails={
          pendingRheaEvmAfterApproval
            ? {
                spender: pendingRheaEvmAfterApproval.approval.spender,
                amount: formatBaseUnitAmount(
                  pendingRheaEvmAfterApproval.approval.amountRaw,
                  swap.tokenIn.decimals
                ),
                symbol: swap.tokenIn.symbol,
                signsOrder: rheaReview.execution.kind === 'evm-signature'
              }
            : undefined
        }
        insufficient={hasInsufficientFunds || preparedFeeUnaffordable}
        insufficientSymbol={reviewBalanceSymbol}
        actionStatus={zcashSyncActionStatus}
      />
    )
  }
  return null
}
