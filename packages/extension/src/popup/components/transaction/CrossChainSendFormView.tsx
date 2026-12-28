import { useState, type ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { QuoteFeeAmount } from './QuoteFeeAmount'
import type { RheaSwapToken } from '@/core/services/rhea-swap'
import { formatChainName, formatSymbol } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { insufficientBalanceLabel } from '@/popup/components/swap/swap-copy'
import { ChainSelector, type ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import {
  getSwapQuoteNotice,
  NO_SWAP_ROUTE_NOTICE,
  presentNearBalanceShortage,
  readNearBalanceShortage
} from '@/popup/services/swap-quote-error-message'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { RouteProviderLabel } from './RouteProviderLabel'
import { SendRouteInfoCard, SendFormActions } from './SendInputCards'
import { SendFormSlot } from './SendFormLayout'
import type { TransactionNoticeContent } from './TransactionNotice'
import { useNearAccessKeyUnavailableNotice } from './NearAccessKeyUnavailableNotice'
import {
  ConfidentialFeeCoverage,
  type ConfidentialFeeCoverageMode
} from './ConfidentialFeeCoverage'

interface CrossChainSendFormViewProps {
  readonly shareForm: boolean
  readonly tokenIn: RheaSwapToken | null
  readonly tokenOut: RheaSwapToken | null
  readonly destinationOptions: readonly ChainSelectorOption[]
  readonly selectedDestinationChainId?: string | null
  readonly onSelectDestination: (chainId: string) => void
  readonly amount: string
  readonly estimatedOut: string
  readonly payAtMost?: { readonly value: string; readonly symbol: string }
  readonly routeCost?: string | null
  readonly appFee?: { readonly sourceAmountRaw: string; readonly bps: number }
  readonly recipient: string
  readonly spendableBalance: string
  readonly onSelectSourceAsset?: () => void
  readonly initializing?: boolean
  readonly destinationNameFallback?: string
  readonly sourceSymbolFallback?: string
  readonly sourceNetworkNameFallback?: string
  readonly isQuoting: boolean
  readonly quoteError?: string | null
  readonly recipientError?: string | null
  readonly catalogError: boolean
  readonly sourceAssetsLoading: boolean
  readonly destinationAssetsLoading: boolean
  readonly destinationNetworksLoading?: boolean
  readonly hasInsufficientFunds: boolean
  readonly maxDisabled: boolean
  readonly maxDisabledReason?: string
  readonly canGetQuote: boolean
  readonly actionLoading: boolean
  readonly providerName?: string
  readonly routerName?: string
  readonly onAmountChange: (value: string) => void
  readonly onMaxClick?: () => void
  readonly onRecipientChange: (value: string) => void
  readonly onSelectRecipient?: () => void
  readonly onRetryCatalog: () => void
  readonly onRetryQuote?: () => void
  readonly onReview: () => void
  readonly networkFee?: ReactNode
  readonly networkFeeNotice?: TransactionNoticeContent | null
  readonly feeCoverage?: {
    readonly value: ConfidentialFeeCoverageMode
    readonly onValueChange: (value: ConfidentialFeeCoverageMode) => void
    readonly coveredAmount: string | null
    readonly deductedAmount: string | null
    readonly symbol: string | null
    readonly disabled?: boolean
  }
}

export function CrossChainSendFormView({
  shareForm,
  tokenIn,
  tokenOut,
  destinationOptions,
  selectedDestinationChainId,
  onSelectDestination,
  amount,
  estimatedOut,
  payAtMost,
  routeCost,
  appFee,
  recipient,
  spendableBalance,
  onSelectSourceAsset,
  initializing = false,
  destinationNameFallback,
  sourceSymbolFallback,
  sourceNetworkNameFallback,
  isQuoting,
  quoteError,
  recipientError,
  catalogError,
  sourceAssetsLoading,
  destinationAssetsLoading,
  destinationNetworksLoading = false,
  hasInsufficientFunds,
  maxDisabled,
  maxDisabledReason,
  canGetQuote,
  actionLoading,
  providerName,
  routerName,
  onAmountChange,
  onMaxClick,
  onRecipientChange,
  onSelectRecipient,
  onRetryCatalog,
  onRetryQuote,
  onReview,
  networkFee,
  networkFeeNotice,
  feeCoverage
}: CrossChainSendFormViewProps) {
  const { t } = useTranslation()
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const sourceSymbol = formatSymbol(tokenIn?.symbol) || sourceSymbolFallback || t('portfolio.token')
  const quoteNotice = getSwapQuoteNotice(quoteError, t)
  const keyNotice = useNearAccessKeyUnavailableNotice(quoteError)
  const nearBalanceShortage = quoteError ? readNearBalanceShortage(quoteError) : null
  const destinationId = selectedDestinationChainId ?? tokenOut?.rheaChainId ?? null
  const destination = destinationOptions.find(option => option.id === destinationId)
  const destinationName =
    destination?.name ??
    destinationNameFallback ??
    (tokenOut ? formatChainName(tokenOut.blockchain) : t('common.selectNetwork'))

  return (
    <>
      <SendFormSlot
        inline={!shareForm}
        adapter={{
          recipient: {
            id: 'cross-chain-send-recipient',
            value: recipient,
            onChange: onRecipientChange,
            placeholder: t('send.enterAddress'),
            readOnly: initializing,
            invalid: Boolean(recipientError),
            onSelectRecipient,
            notice: recipientError ? { message: recipientError } : null,
            network: {
              name: destinationName,
              icon: destination?.icon ?? tokenOut?.blockchain ?? destinationNameFallback,
              onSelect: () => setNetworkPickerOpen(true),
              disabled:
                initializing || (destinationAssetsLoading && destinationOptions.length === 0)
            }
          },
          amount: {
            ariaLabel: `${sourceSymbol} amount`,
            decimals: feeCoverage?.value === 'cover' ? tokenOut?.decimals : tokenIn?.decimals,
            value: amount,
            onChange: onAmountChange,
            disabled: initializing || sourceAssetsLoading,
            invalid: hasInsufficientFunds,
            notice: hasInsufficientFunds
              ? { message: insufficientBalanceLabel(t, tokenIn?.symbol), tone: 'warning' }
              : null
          },
          asset: {
            assetId: tokenIn?.assetId,
            symbol: sourceSymbol,
            icon: tokenIn?.icon ?? undefined,
            networkName: tokenIn
              ? formatChainName(tokenIn.blockchain)
              : (sourceNetworkNameFallback ?? ''),
            blockchain: tokenIn?.blockchain ?? sourceNetworkNameFallback,
            onSelectAsset: onSelectSourceAsset
          },
          balance: { value: spendableBalance },
          maximum: {
            onClick: onMaxClick,
            disabled: initializing || !onMaxClick || maxDisabled,
            title: maxDisabled ? maxDisabledReason : t('send.max')
          }
        }}
        globalNotice={
          catalogError
            ? { message: t('swap.assetsFailed'), onRetry: onRetryCatalog }
            : !recipientError && !hasInsufficientFunds && !isQuoting && keyNotice
              ? keyNotice
              : !recipientError && !hasInsufficientFunds && !isQuoting && quoteError
                ? {
                    message: nearBalanceShortage
                      ? presentNearBalanceShortage(quoteError, t)
                      : (quoteNotice ?? quoteError),
                    tone: nearBalanceShortage
                      ? 'warning'
                      : quoteNotice
                        ? 'muted'
                        : onRetryQuote
                          ? 'warning'
                          : 'error',
                    onRetry:
                      nearBalanceShortage || quoteError === NO_SWAP_ROUTE_NOTICE
                        ? undefined
                        : onRetryQuote
                  }
                : null
        }
        footer={
          <SendFormActions
            onContinue={onReview}
            disabled={initializing || !canGetQuote || hasInsufficientFunds || isQuoting}
            loading={actionLoading || isQuoting}
          />
        }
      >
        {feeCoverage ? (
          <ConfidentialFeeCoverage
            value={feeCoverage.value}
            onValueChange={feeCoverage.onValueChange}
            coveredAmount={feeCoverage.coveredAmount}
            deductedAmount={feeCoverage.deductedAmount}
            symbol={feeCoverage.symbol}
            disabled={feeCoverage.disabled}
          />
        ) : null}
        <SendRouteInfoCard
          provider={
            !isQuoting && providerName ? (
              <RouteProviderLabel router={providerName} routerName={routerName} />
            ) : (
              '—'
            )
          }
          fee={
            !isQuoting && tokenIn && appFee?.bps ? (
              <QuoteFeeAmount
                {...appFee}
                decimals={tokenIn.decimals}
                symbol={sourceSymbol}
                fallbackAmount={routeCost}
              />
            ) : isQuoting || routeCost === undefined ? (
              '—'
            ) : routeCost === null ? (
              t('portfolio.unavailable')
            ) : (
              <AmountDisplay value={routeCost} symbol={sourceSymbol} profile="fee" />
            )
          }
          estimatedReceive={
            !isQuoting && feeCoverage?.value === 'cover' && payAtMost
              ? { ...payAtMost, payAtMost: true }
              : !isQuoting && tokenOut && estimatedOut
                ? { value: estimatedOut, symbol: formatSwapReceiveSymbol(tokenOut) || sourceSymbol }
                : undefined
          }
          networkFee={networkFee}
          networkFeeNotice={networkFeeNotice}
        />
      </SendFormSlot>
      <ChainSelector
        open={networkPickerOpen}
        onOpenChange={setNetworkPickerOpen}
        options={destinationOptions}
        enabledFirst
        loading={destinationNetworksLoading}
        allowSelectionWhileLoading
        selectedId={destinationId}
        onSelect={onSelectDestination}
      />
    </>
  )
}
