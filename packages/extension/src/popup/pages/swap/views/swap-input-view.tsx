import { useId, useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import type { AddressType, FundingSource } from '@/types'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import type { RheaSwapRouteView } from '@/services/swap/providers/rhea'
import { formatInsufficientBalance, formatSortAddress } from '@/lib/format'
import { formatFeeAmount } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { getSwapQuoteNotice } from '@/services/swap/providers/rhea/quote-errors'
import { ExecutionAccountBadge } from '@/popup/components/account/ExecutionAccountSelector'
import { Button } from '@/popup/components/ui/button'
import { SwapAssetPair } from './swap-asset-pair'
import { SwapInputNotices } from './swap-input-notices'
import { SwapProviderCard } from './swap-provider-card'
import { SwapProviderRoutes } from './swap-provider-routes'
import { SwapQuoteDetails } from './swap-quote-details'
import { SwapReceiveAddress } from './swap-receive-address'

interface SwapInputViewProps {
  tokenIn: NearIntentsToken | null
  tokenOut: NearIntentsToken | null
  tokenInAssetId?: string
  tokenOutAssetId?: string
  tokenInSymbol?: string
  tokenOutSymbol?: string
  isZecSource: boolean
  isZecDestination: boolean
  requiresRecipientAddress: boolean
  canSwitchTokens: boolean
  reverseUnavailableReason?: string | null
  switchingTokens?: boolean
  amountIn: string
  estimatedOut: string
  isEstimatedOut: boolean
  fromFiat: string
  toFiat: string
  rate: string
  providerName?: string
  routerName?: string
  providerAlternatives?: readonly RheaSwapRouteView[]
  providerSelectedAmountRaw?: string
  showProviderCard?: boolean
  providerIsBestPrice?: boolean
  onSelectProviderRoute?: (index: number) => void
  onRefreshQuote?: () => void
  topContent?: ReactNode
  hideAccountDetails?: boolean
  addressType: AddressType
  destinationIsConfidential?: boolean
  destinationAddress?: string
  spendableBalance: string
  destinationTokenBalance?: string
  destinationBalanceLoading?: boolean
  availableBalance?: string
  pendingBalance?: string
  recipientError?: string | null
  slippage: number
  networkFee?: string
  quoteFee?: ReactNode
  isQuoting: boolean
  quoteError?: string | null
  onEnableReceiveNetwork?: () => void
  maxLoading?: boolean
  maxDisabled?: boolean
  maxDisabledReason?: string
  catalogError?: boolean
  sourceAssetsLoading?: boolean
  destinationAssetsLoading?: boolean
  canGetQuote: boolean
  hasInsufficientFunds?: boolean
  insufficientMessage?: string
  walletManagedRefundAddress?: string
  feeIsApproximate?: boolean
  sourceAddress?: string
  sourceBadge?: string
  sourceZcashFundingSource?: FundingSource
  destinationBadge?: string
  sourceAccountAction?: ReactNode
  onSelectDestinationAccount?: () => void
  destinationAssetLocked?: boolean
  sourceAssetLocked?: boolean
  hideSwitchAssets?: boolean
  hideReceiveAddress?: boolean
  actionLabel?: string
  actionLoading?: boolean
  actionStatus?: ReactNode
  onAmountInChange: (value: string) => void
  focusAmountOnMount?: boolean
  amountFocusToken?: number
  onMaxClick?: () => void
  onRecipientAddressChange: (value: string) => void
  onSelectRecipientFromWallet?: () => void
  onSelectToken: (type: 'in' | 'out') => void
  onSwitchTokens: () => void
  onRetryTokenCatalog: () => void
  onRetryQuote?: () => void
  retryQuoteLabel?: string
  onGetQuote: () => void
}

export function SwapInputView({
  tokenIn,
  tokenOut,
  tokenInAssetId,
  tokenOutAssetId,
  tokenInSymbol,
  tokenOutSymbol,
  isZecSource,
  isZecDestination,
  requiresRecipientAddress,
  canSwitchTokens,
  reverseUnavailableReason,
  switchingTokens = false,
  amountIn,
  estimatedOut,
  isEstimatedOut,
  fromFiat,
  toFiat,
  rate,
  providerName,
  routerName,
  providerAlternatives = [],
  providerSelectedAmountRaw,
  showProviderCard = false,
  providerIsBestPrice = false,
  onSelectProviderRoute,
  onRefreshQuote,
  topContent,
  hideAccountDetails = false,
  addressType,
  destinationIsConfidential = false,
  destinationAddress,
  spendableBalance,
  destinationTokenBalance,
  destinationBalanceLoading = false,
  availableBalance,
  pendingBalance,
  recipientError,
  slippage,
  networkFee,
  quoteFee,
  isQuoting,
  quoteError,
  onEnableReceiveNetwork,
  maxLoading = false,
  maxDisabled = false,
  maxDisabledReason,
  catalogError = false,
  sourceAssetsLoading = false,
  destinationAssetsLoading = false,
  canGetQuote,
  hasInsufficientFunds,
  insufficientMessage,
  walletManagedRefundAddress,
  feeIsApproximate,
  sourceAddress,
  sourceBadge,
  sourceZcashFundingSource,
  destinationBadge: destinationBadgeOverride,
  sourceAccountAction,
  onSelectDestinationAccount,
  destinationAssetLocked = false,
  sourceAssetLocked = false,
  hideSwitchAssets = false,
  hideReceiveAddress = false,
  actionLabel = 'Swap',
  actionLoading = false,
  actionStatus,
  onAmountInChange,
  focusAmountOnMount = false,
  amountFocusToken,
  onMaxClick,
  onRecipientAddressChange,
  onSelectRecipientFromWallet,
  onSelectToken,
  onSwitchTokens,
  onRetryTokenCatalog,
  onRetryQuote,
  retryQuoteLabel,
  onGetQuote
}: SwapInputViewProps) {
  const amountErrorId = useId()
  const recipientErrorId = useId()
  const [recipientSelectorOpen, setRecipientSelectorOpen] = useState(false)
  const [routesOpen, setRoutesOpen] = useState(false)
  const destinationBadge =
    destinationBadgeOverride ??
    (isZecDestination && !requiresRecipientAddress
      ? addressType === 'shielded'
        ? 'Shield'
        : 'Transparent'
      : undefined)
  const balanceValidationMessage =
    hasInsufficientFunds && !recipientError
      ? (insufficientMessage ?? formatInsufficientBalance(tokenIn?.symbol ?? tokenInSymbol))
      : undefined
  const hasQuoteDetails = Boolean(estimatedOut) && rate !== '...' && rate !== '0'
  const quoteNotice = getSwapQuoteNotice(quoteError)
  const providerNetworkFeeLabel =
    isZecSource && networkFee !== undefined ? `${formatFeeAmount(networkFee)} ZEC` : null
  const providerFees =
    quoteFee || providerNetworkFeeLabel ? (
      <div className="mt-1.5 space-y-1.5 text-muted">
        {quoteFee && (
          <div className="flex justify-between gap-2">
            <span>Fee</span>
            <span className="text-right text-foreground">{quoteFee}</span>
          </div>
        )}
        {providerNetworkFeeLabel && (
          <div className="flex justify-between gap-2">
            <span>Network fee</span>
            <span className="text-right text-foreground">{providerNetworkFeeLabel}</span>
          </div>
        )}
      </div>
    ) : undefined

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-2">
        {topContent}
        <SwapAssetPair
          from={{
            token: tokenIn,
            fallbackAssetId: tokenInAssetId,
            fallbackSymbol: tokenInSymbol,
            zcashFundingSource: isZecSource ? sourceZcashFundingSource : undefined,
            amount: amountIn,
            fiatValue: fromFiat,
            accountAddress: hideAccountDetails ? undefined : sourceAddress,
            accountBadge: hideAccountDetails
              ? undefined
              : (sourceBadge ?? (isZecSource ? 'Shield' : undefined)),
            accountAction: hideAccountDetails && !isZecSource ? undefined : sourceAccountAction,
            balance: isZecSource ? (availableBalance ?? spendableBalance) : spendableBalance,
            balanceHelp: isZecSource,
            pendingBalance: isZecSource ? pendingBalance : undefined,
            onTokenSelect: () => onSelectToken('in'),
            tokenSelectDisabled: sourceAssetsLoading,
            tokenSelectLocked: sourceAssetLocked,
            onAmountChange: onAmountInChange,
            autoFocusAmount: focusAmountOnMount,
            amountFocusToken,
            onMaxClick,
            maxLoading,
            maxDisabled,
            maxDisabledReason,
            amountErrorId: balanceValidationMessage ? amountErrorId : undefined
          }}
          to={{
            token: tokenOut,
            fallbackAssetId: tokenOutAssetId,
            fallbackSymbol: tokenOutSymbol,
            displaySymbol:
              formatSwapReceiveSymbol(
                tokenOut ?? { symbol: tokenOutSymbol, assetId: tokenOutAssetId }
              ) || undefined,
            zcashFundingSource:
              isZecDestination && !destinationIsConfidential ? addressType : undefined,
            tokenNetworkLabel: destinationIsConfidential ? 'NEAR Confidential' : undefined,
            amount: estimatedOut,
            fiatValue: toFiat,
            accountAddress: hideAccountDetails ? undefined : destinationAddress,
            accountBadge: hideAccountDetails ? undefined : destinationBadge,
            accountFallbackLabel: hideAccountDetails
              ? undefined
              : requiresRecipientAddress
                ? 'Custom address'
                : 'Wallet',
            balance:
              destinationTokenBalance !== undefined
                ? destinationTokenBalance
                : destinationBalanceLoading
                  ? '—'
                  : undefined,
            balanceLoading: destinationBalanceLoading && destinationTokenBalance === undefined,
            accountAction:
              !hideAccountDetails &&
              !hideReceiveAddress &&
              tokenOut &&
              !destinationAssetsLoading ? (
                <button
                  type="button"
                  onClick={() =>
                    onSelectDestinationAccount
                      ? onSelectDestinationAccount()
                      : setRecipientSelectorOpen(true)
                  }
                  aria-label="Choose receive account"
                  title={destinationAddress || 'Choose receive account'}
                  className="flex min-w-0 items-center gap-1.5 text-xs transition-colors hover:text-primary"
                >
                  <span className="min-w-0 truncate font-mono text-xs text-muted">
                    {destinationAddress
                      ? formatSortAddress(destinationAddress)
                      : requiresRecipientAddress
                        ? 'Custom address'
                        : 'Wallet'}
                  </span>
                  {destinationBadge &&
                    (destinationBadge === 'Public' || destinationBadge === 'Incognito' ? (
                      <ExecutionAccountBadge
                        mode={destinationBadge === 'Public' ? 'main' : 'private'}
                        className="h-[17px] px-1.5"
                      />
                    ) : (
                      <span
                        className={cn(
                          'shrink-0 rounded px-1.5 text-[10px] font-medium leading-[17px]',
                          destinationBadge === 'Shield'
                            ? 'bg-success/10 text-success'
                            : 'bg-white/7 text-muted'
                        )}
                      >
                        {destinationBadge}
                      </span>
                    ))}
                  <Icon icon="lucide:chevron-down" width={12} height={12} className="shrink-0" />
                </button>
              ) : undefined,
            onTokenSelect: () => onSelectToken('out'),
            tokenSelectDisabled: destinationAssetsLoading,
            tokenSelectLocked: destinationAssetLocked,
            isAmountLoading: isQuoting,
            isEstimatedAmount: isEstimatedOut
          }}
          canSwitchAssets={canSwitchTokens}
          reverseUnavailableReason={reverseUnavailableReason}
          switchingTokens={switchingTokens}
          hideSwitchAssets={hideSwitchAssets}
          onSwitchAssets={onSwitchTokens}
        />

        {showProviderCard && providerName && tokenOut && (
          <SwapProviderCard
            slippage={slippage}
            providerName={providerName}
            routerName={routerName}
            outputAmount={estimatedOut}
            outputSymbol={formatSwapReceiveSymbol(tokenOut)}
            isBestPrice={providerIsBestPrice}
            action={
              providerAlternatives.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setRoutesOpen(true)}
                  className="flex items-center gap-1 text-muted hover:text-foreground"
                  aria-label={`Choose provider from ${providerAlternatives.length + 1} routes`}
                >
                  {providerAlternatives.length + 1} providers
                  <Icon icon="lucide:chevron-right" width={13} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onRefreshQuote}
                  disabled={!onRefreshQuote || isQuoting}
                  className="flex size-6 items-center justify-center text-muted hover:text-foreground disabled:opacity-50"
                  aria-label="Refresh provider"
                  title="Refresh provider"
                >
                  <Icon icon="lucide:refresh-cw" width={14} />
                </button>
              )
            }
            details={providerFees}
          />
        )}

        {onEnableReceiveNetwork && (
          <Button
            type="button"
            variant="ghost"
            onClick={onEnableReceiveNetwork}
            className="mt-1 h-8 px-1 text-xs text-primary"
          >
            Enable receive network
          </Button>
        )}

        <SwapReceiveAddress
          tokenOut={tokenOut}
          requiresRecipientAddress={requiresRecipientAddress}
          destinationAddress={destinationAddress}
          destinationAssetsLoading={destinationAssetsLoading}
          recipientError={recipientError}
          recipientErrorId={recipientErrorId}
          recipientSelectorOpen={recipientSelectorOpen}
          hideReceiveAddress={hideReceiveAddress}
          hasDestinationAccountSelector={Boolean(onSelectDestinationAccount)}
          onRecipientSelectorOpenChange={setRecipientSelectorOpen}
          onRecipientAddressChange={onRecipientAddressChange}
          onSelectRecipientFromWallet={onSelectRecipientFromWallet}
        />

        {hasQuoteDetails && !showProviderCard && (
          <SwapQuoteDetails
            tokenIn={tokenIn}
            tokenOut={tokenOut}
            rate={rate}
            isEstimatedOut={isEstimatedOut}
            providerName={providerName}
            routerName={routerName}
            networkFee={networkFee}
            isZecSource={isZecSource}
            feeIsApproximate={feeIsApproximate}
            walletManagedRefundAddress={walletManagedRefundAddress}
          />
        )}
        <SwapInputNotices
          balanceValidationMessage={balanceValidationMessage}
          amountErrorId={amountErrorId}
          recipientError={recipientError}
          recipientSelectorOpen={recipientSelectorOpen}
          recipientErrorId={recipientErrorId}
          catalogError={catalogError}
          isQuoting={isQuoting}
          quoteError={quoteError}
          quoteNotice={quoteNotice}
          onRetryTokenCatalog={onRetryTokenCatalog}
          onRetryQuote={onRetryQuote}
          retryQuoteLabel={retryQuoteLabel}
        />
      </div>

      <div className="page-footer">
        {actionStatus}
        <Button
          onClick={onGetQuote}
          disabled={!canGetQuote || hasInsufficientFunds || actionLoading}
          isLoading={isQuoting || actionLoading}
          className="h-[45px] w-full text-base font-semibold leading-[21px] text-black"
        >
          {actionLabel}
        </Button>
      </div>

      <SwapProviderRoutes
        open={routesOpen && showProviderCard && providerAlternatives.length > 0}
        providerName={providerName}
        routerName={routerName}
        providerIsBestPrice={providerIsBestPrice}
        estimatedOut={estimatedOut}
        tokenOut={tokenOut}
        providerFees={providerFees}
        providerAlternatives={providerAlternatives}
        providerSelectedAmountRaw={providerSelectedAmountRaw}
        isQuoting={isQuoting}
        onOpenChange={setRoutesOpen}
        onRefreshQuote={onRefreshQuote}
        onSelectProviderRoute={onSelectProviderRoute}
      />
    </>
  )
}
