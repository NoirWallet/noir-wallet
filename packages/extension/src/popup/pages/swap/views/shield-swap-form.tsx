import { useId } from 'react'
import { SwapProviderCard } from './swap-provider-card'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ShieldSwapTokenDialog } from '../components/shield-swap-token-dialog'
import { Button } from '@/popup/components/ui/button'
import { classifyError } from '@/lib/errors'
import { findSavedSwapToken } from '@/popup/pages/swap/model/token-selection'
import { formatShieldQuoteTime } from '@/popup/pages/shield/model/transfer'
import { SwapAssetPair } from './swap-asset-pair'
import type { useShieldSwap } from '../hooks/use-shield-swap'

type ShieldSwapModel = ReturnType<typeof useShieldSwap>

export function ShieldSwapFormView({
  model,
  onRefreshPortfolio
}: {
  readonly model: ShieldSwapModel
  readonly onRefreshPortfolio: () => Promise<void>
}) {
  const amountErrorId = useId()
  const {
    active,
    tokens,
    sharedPair,
    fromId,
    toId,
    amountFocusToken,
    from,
    to,
    fromToken,
    toToken,
    fromDisplaySymbol,
    toDisplaySymbol,
    fromPickerChain,
    toPickerChain,
    nativeDestinationChain,
    preferredSourceId,
    preferredDestinationId,
    amount,
    fromFiat,
    toFiat,
    fromPrice,
    toPrice,
    balance,
    balanceLoading,
    hidden,
    busy,
    connecting,
    visibleAmountError,
    currentBalance,
    trustedBalances,
    canReverse,
    reverseUnavailableReason,
    displayOutput,
    previewLoading,
    nativeZecDestination,
    nativeZecRecipient,
    nativeZecDestinationKey,
    preview,
    previewOutput,
    previewRequest,
    slippage,
    actionError,
    balanceNotice,
    status,
    noRoute,
    previewError,
    previewNotice,
    retryPreview,
    connectShieldRequired,
    canManageNear,
    validAmount,
    picker,
    setPicker,
    sourcePickerSwap,
    sourceSelectedKey,
    switchAssets,
    selectDestination,
    selectSource,
    connectShield,
    changeAmount,
    useMaximum,
    review
  } = model

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-2">
        <SwapAssetPair
          from={{
            token: fromToken,
            fallbackAssetId: preferredSourceId ?? undefined,
            fallbackSymbol:
              findSavedSwapToken(tokens, preferredSourceId)?.symbol ??
              (fromId === null ? sharedPair?.tokenInSymbol : undefined),
            displaySymbol: fromDisplaySymbol,
            tokenBadgeBlockchain: fromPickerChain?.badgeBlockchain,
            tokenNetworkLabel: 'NEAR Confidential',
            amount,
            fiatValue: fromPrice ? fromFiat : '',
            balance: hidden ? '••••' : (balance ?? '—'),
            balanceLoading: !hidden && balanceLoading,
            tokenSelectDisabled: tokens.length === 0,
            onTokenSelect: () => setPicker('from'),
            tokenSelectLocked: busy,
            amountFocusToken:
              active && amountFocusToken && amountFocusToken > 0 ? amountFocusToken : undefined,
            autoFocusAmount: active,
            onAmountChange: changeAmount,
            amountErrorId: visibleAmountError ? amountErrorId : undefined,
            onMaxClick: useMaximum,
            maxDisabled: busy || connecting || currentBalance === null || currentBalance === '0',
            maxDisabledReason: !trustedBalances
              ? 'Shield balance unavailable'
              : 'No available balance'
          }}
          to={{
            token: toToken,
            fallbackAssetId: preferredDestinationId ?? undefined,
            fallbackSymbol:
              findSavedSwapToken(tokens, preferredDestinationId)?.symbol ??
              (toId === null ? sharedPair?.tokenOutSymbol : undefined),
            displaySymbol: toDisplaySymbol,
            tokenBadgeBlockchain:
              nativeDestinationChain?.badgeBlockchain ?? toPickerChain?.badgeBlockchain,
            tokenNetworkLabel: nativeDestinationChain?.chainName ?? 'NEAR Confidential',
            zcashFundingSource: nativeZecDestination ?? undefined,
            accountAddress: nativeZecRecipient,
            amount: displayOutput,
            fiatValue: toPrice ? toFiat : '',
            onTokenSelect: () => setPicker('to'),
            tokenSelectDisabled: tokens.length === 0,
            tokenSelectLocked: busy,
            isAmountLoading: previewLoading,
            isEstimatedAmount: previewLoading && Boolean(displayOutput)
          }}
          canSwitchAssets={Boolean(!busy && from && to && canReverse)}
          reverseUnavailableReason={
            canReverse ? undefined : (reverseUnavailableReason ?? 'Reverse route is unavailable')
          }
          onSwitchAssets={switchAssets}
        />
        {preview && from && to && previewOutput && (
          <SwapProviderCard
            slippage={slippage}
            providerName="near-confidential"
            outputAmount={previewOutput}
            outputSymbol={to.asset.metadata.symbol}
            details={
              preview.appFeeBps !== undefined || preview.timeEstimateSeconds !== undefined ? (
                <div className="mt-1.5 space-y-1.5 text-muted">
                  {preview.appFeeBps !== undefined && previewRequest && (
                    <div className="flex items-center justify-between gap-2">
                      <span>Fee</span>
                      <span className="text-right text-foreground">
                        <QuoteFeeAmount
                          sourceAmountRaw={previewRequest.source.amountRaw}
                          decimals={from.asset.metadata.decimals}
                          symbol={from.asset.metadata.symbol}
                          bps={preview.appFeeBps}
                        />
                      </span>
                    </div>
                  )}
                  {preview.timeEstimateSeconds !== undefined && (
                    <div className="flex items-center justify-between gap-2">
                      <span>Est. time</span>
                      <span className="text-foreground">
                        {formatShieldQuoteTime(preview.timeEstimateSeconds)}
                      </span>
                    </div>
                  )}
                </div>
              ) : undefined
            }
          />
        )}
        {actionError || balanceNotice ? (
          <TransactionNotice
            className="mt-3"
            tone={actionError ? 'error' : 'warning'}
            message={
              classifyError(actionError || balanceNotice, { source: from?.asset.metadata.symbol })
                .userMessage
            }
          />
        ) : status === 'error' && tokens.length === 0 && trustedBalances ? (
          <TransactionNotice
            className="mt-3"
            message="Shield assets are unavailable"
            onRetry={() => void onRefreshPortfolio()}
          />
        ) : visibleAmountError ? (
          <TransactionNotice
            id={amountErrorId}
            className="mt-3"
            tone="warning"
            role="alert"
            message={visibleAmountError}
          />
        ) : !previewLoading && (noRoute || previewError) ? (
          <TransactionNotice
            className="mt-3"
            tone={previewNotice ? 'muted' : 'warning'}
            message={
              previewNotice ??
              classifyError(previewError, { source: from?.asset.metadata.symbol }).userMessage
            }
            onRetry={noRoute ? undefined : retryPreview}
          />
        ) : null}
      </div>
      <div className="page-footer">
        <Button
          size="wallet"
          className="w-full disabled:bg-card disabled:text-muted disabled:opacity-100"
          isLoading={
            connectShieldRequired
              ? connecting
              : busy || (validAmount && Boolean(previewRequest) && previewLoading)
          }
          disabled={
            connectShieldRequired
              ? connecting || busy
              : !canManageNear ||
                !trustedBalances ||
                !from ||
                !to ||
                !validAmount ||
                !previewRequest ||
                !preview ||
                previewLoading ||
                busy
          }
          onClick={() => void (connectShieldRequired ? connectShield() : review.prepare())}
        >
          {connectShieldRequired ? 'Connect Shield' : 'Swap'}
        </Button>
      </div>
      <ShieldSwapTokenDialog
        resetKey={picker ?? 'closed'}
        open={active && picker !== null}
        onOpenChange={open => {
          if (!open) setPicker(null)
        }}
        purpose={picker === 'to' ? 'swap-destination' : 'swap-source'}
        excludedAssetId={picker === 'to' ? from?.asset.asset.id : undefined}
        swap={picker === 'from' ? sourcePickerSwap : undefined}
        selectedKey={
          picker === 'to'
            ? nativeZecDestination
              ? nativeZecDestinationKey
              : to?.asset.asset.id
            : sourceSelectedKey
        }
        onSelect={selection => {
          if (picker === 'to') {
            if (!selection.kind) return
            selectDestination({
              kind: selection.kind,
              key: selection.key,
              fundingSource: selection.fundingSource
            })
            return
          }
          selectSource(selection.key)
        }}
      />
    </div>
  )
}
