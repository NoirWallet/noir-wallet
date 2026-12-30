import { useTranslation } from '@/i18n'
import { insufficientBalanceLabel } from '@/popup/components/swap/swap-copy'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { NearAccessKeyUnavailableNotice } from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'
import { isNearAccessKeyUnavailableMessage } from '@/popup/pages/near/access-keys/near-access-key-unavailable'
import { Icon } from '@iconify/react'
import type { AddressType, FundingSource } from '@/types'
import { isFundingSource } from '@/core/zcash/address'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { SwapRouteOption } from '@/services/swap/quote-routing'
import { formatChainName, formatSortAddress, formatSymbol } from '@/lib/format'
import {
  formatBaseUnitDecimalAmount,
  formatFeeAmount,
  formatFiatAmount,
  formatTokenQuantity,
  isAmountDraft
} from '@/lib/number-format'
import { cn } from '@/lib/utils'
import { ExecutionAccountBadge } from '@/popup/components/account/ExecutionAccountSelector'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { Button } from '@/popup/components/ui/button'
import { BalanceSkeleton, Skeleton } from '@/popup/components/ui/skeleton'
import { BalanceHelp } from '@/popup/components/transaction/BalanceHelp'
import { RouteProviderLabel } from '@/popup/components/transaction/RouteProviderLabel'
import { SendRecipientInputCard } from '@/popup/components/transaction/SendInputCards'
import { safeBig } from '@/lib/big'
import { AmountInput } from '@/popup/components/ui/amount-input'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { getSwapCatalogChainForAsset } from '@/services/swap/swap-catalog-loading'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import {
  getSwapQuoteNotice,
  NO_SWAP_ROUTE_NOTICE,
  presentNearBalanceShortage,
  readNearBalanceShortage,
  SWAP_APPROVAL_FAILED,
  SWAP_PROVIDER_UNAVAILABLE,
  SWAP_SLIPPAGE_SUGGESTION
} from '@/services/swap/swap-quote-error-message'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'

export function SwapProviderCard({
  slippage,
  providerName,
  routerName,
  outputAmount,
  outputSymbol,
  isBestPrice = false,
  action,
  details
}: {
  readonly slippage: number
  readonly providerName: string
  readonly routerName?: string
  readonly outputAmount: string
  readonly outputSymbol: string
  readonly isBestPrice?: boolean
  readonly action?: ReactNode
  readonly details?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="mt-2 rounded-lg border border-white/15 px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2 py-1">
        <span className="text-muted">{t('swap.slippage')}</span>
        <span>{slippage}%</span>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 py-1">
        <span className="text-muted">{t('send.provider')}</span>
        {action}
      </div>
      <div className="mt-1.5 rounded-md bg-white/5 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <RouteProviderLabel
            router={providerName}
            routerName={routerName}
            size={24}
            className="font-medium"
          />
          {isBestPrice && (
            <span className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success">
              {t('swap.bestPrice')}
            </span>
          )}
          <span
            className="ml-auto min-w-0 truncate text-right font-medium"
            title={`${outputAmount} ${formatSymbol(outputSymbol)}`}
          >
            {formatTokenQuantity(outputAmount)} {formatSymbol(outputSymbol)}
          </span>
        </div>
        {details}
      </div>
    </div>
  )
}

interface SwapInputViewProps {
  tokenIn: SwapToken | null
  tokenOut: SwapToken | null
  tokenInAssetId?: string
  tokenOutAssetId?: string
  tokenInSymbol?: string
  tokenOutSymbol?: string
  /** Public swap shows the catalog symbol. Cross-chain receive still labels wrap.near as NEAR. */
  catalogSymbols?: boolean
  isZecSource: boolean
  isZecDestination: boolean
  requiresRecipientAddress: boolean
  canSwitchTokens: boolean
  reverseUnavailableReason?: string | null
  switchingTokens?: boolean
  amountIn: string
  amountDecimals?: number
  estimatedOut: string
  fromFiat: string
  toFiat: string
  rate: string
  providerName?: string
  routerName?: string
  providerAlternatives?: readonly SwapRouteOption[]
  showProviderCard?: boolean
  providerIsBestPrice?: boolean
  onSelectProviderRoute?: (index: number) => void
  onRefreshQuote?: () => void
  routesOpen: boolean
  setRoutesOpen: (open: boolean) => void
  topContent?: ReactNode
  hideAccountDetails?: boolean
  addressType: AddressType
  destinationIsConfidential?: boolean
  destinationAddress?: string
  spendableBalance: string
  availableBalance?: string
  pendingBalance?: string
  recipientError?: string | null
  slippage: number
  networkFee?: string
  networkFeeControl?: ReactNode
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
  onRecipientAddressChange?: (value: string) => void
  onSelectRecipientFromWallet?: () => void
  onSelectToken: (type: 'in' | 'out') => void
  onSwitchTokens: () => void
  onRetryTokenCatalog: () => void
  onAdjustSlippage?: () => void
  onRetryQuote?: () => void
  retryQuoteLabel?: string
  onGetQuote: () => void
}

interface SwapAssetCardProps {
  direction: 'From' | 'To'
  token: SwapToken | null
  fallbackAssetId?: string
  fallbackSymbol?: string
  displaySymbol?: string
  tokenBadgeBlockchain?: string
  tokenNetworkLabel?: string
  zcashFundingSource?: FundingSource
  amount: string
  decimals?: number
  fiatValue: string
  accountAddress?: string
  accountBadge?: string
  accountAction?: ReactNode
  accountFallbackLabel?: string
  balance?: string
  balanceLoading?: boolean
  onTokenSelect: () => void
  tokenSelectDisabled?: boolean
  tokenSelectLocked?: boolean
  onAmountChange?: (value: string) => void
  autoFocusAmount?: boolean
  amountFocusToken?: number
  onMaxClick?: () => void
  maxLoading?: boolean
  maxDisabled?: boolean
  maxDisabledReason?: string
  isReadOnly?: boolean
  isAmountLoading?: boolean
  amountErrorId?: string
  balanceHelp?: boolean
  pendingBalance?: string
  nativeReceipt?: boolean
}

interface SwapDestinationPanelProps extends Omit<SwapAssetCardProps, 'direction' | 'isReadOnly'> {
  canSwitchAssets: boolean
  reverseUnavailableReason?: string | null
  switchingTokens?: boolean
  hideSwitchAssets?: boolean
  onSwitchAssets: () => void
}

function SwapAssetCardSkeleton({ direction }: { readonly direction: 'From' | 'To' }) {
  const { t } = useTranslation()
  return (
    <section
      className="min-h-[126px] py-3"
      role="status"
      aria-label={direction === 'From' ? t('swap.loadingFrom') : t('swap.loadingTo')}
    >
      <div className="flex h-5 items-center justify-between">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-3 w-14 bg-white/[0.05]" />
      </div>
      <div className="mt-5 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="space-y-2">
            <Skeleton className="h-[26px] w-20" />
            <Skeleton className="h-3 w-16 bg-white/[0.05]" />
          </div>
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton className="ml-auto h-[26px] w-20" />
          <Skeleton className="ml-auto h-3 w-12 bg-white/[0.05]" />
        </div>
      </div>
    </section>
  )
}

function ReceiveAddressSkeleton() {
  const { t } = useTranslation()
  return (
    <div role="status" aria-label={t('swap.loadingAddress')}>
      <Skeleton className="mb-2 h-3.5 w-24" />
      <div className="flex h-[46px] items-center gap-3 rounded-lg bg-card px-3">
        <Skeleton className="size-6 shrink-0 rounded-lg" />
        <Skeleton className="h-3.5 w-36" />
        <Skeleton className="ml-auto h-3 w-12 bg-white/[0.05]" />
      </div>
    </div>
  )
}

export function SwapAssetCard({
  direction,
  token,
  fallbackAssetId,
  fallbackSymbol,
  displaySymbol,
  tokenBadgeBlockchain,
  tokenNetworkLabel,
  zcashFundingSource,
  amount,
  decimals = token?.decimals,
  fiatValue,
  accountAddress,
  accountBadge,
  accountAction,
  accountFallbackLabel,
  balance,
  balanceLoading = false,
  onTokenSelect,
  tokenSelectDisabled = false,
  tokenSelectLocked = false,
  onAmountChange,
  autoFocusAmount = false,
  amountFocusToken,
  onMaxClick,
  maxLoading = false,
  maxDisabled = false,
  maxDisabledReason,
  isReadOnly = false,
  isAmountLoading = false,
  amountErrorId,
  balanceHelp = false,
  pendingBalance,
  nativeReceipt = false
}: SwapAssetCardProps) {
  const { t } = useTranslation()
  const hasAccountDetails = Boolean(accountAddress || accountFallbackLabel || accountBadge)
  const amountField = useRef<HTMLInputElement>(null)
  const amountInputId = useId()
  const invalidDraft = !isReadOnly && !isAmountDraft(amount, decimals)
  const errorId = invalidDraft ? `${amountInputId}-format` : amountErrorId
  const [amountFontSize, setAmountFontSize] = useState(20)
  useLayoutEffect(() => {
    if (isReadOnly || amountFocusToken === undefined) return
    const active = document.activeElement
    if (
      active !== document.body &&
      active?.matches('input, textarea, select, [contenteditable="true"]')
    )
      return
    const frame = window.requestAnimationFrame(() => {
      amountField.current?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [amountFocusToken, isReadOnly])
  useLayoutEffect(() => {
    if (isReadOnly || !amountField.current) return
    const input = amountField.current
    const resize = () => {
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')
      if (!context) return
      const computed = window.getComputedStyle(input)
      context.font = `600 20px ${computed.fontFamily}`
      const textWidth = context.measureText(amount || '0').width
      setAmountFontSize(
        Math.max(
          11,
          Math.min(20, Math.floor(((input.clientWidth - 4) * 20) / Math.max(textWidth, 1)))
        )
      )
    }
    const observer = new ResizeObserver(resize)
    observer.observe(input)
    resize()
    return () => observer.disconnect()
  }, [amount, isReadOnly])
  if (tokenSelectDisabled && !fallbackSymbol) return <SwapAssetCardSkeleton direction={direction} />
  const blockchain = token?.blockchain ?? getSwapCatalogChainForAsset(fallbackAssetId)?.blockchain
  const symbol = formatSymbol(displaySymbol ?? token?.symbol ?? fallbackSymbol)

  return (
    <section className="min-h-[126px] py-3">
      <div className="flex min-h-5 min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs leading-4">
        <div className="flex min-w-0 max-w-full items-center gap-1.5">
          <span className="shrink-0 text-sm font-medium leading-[18px] text-muted">
            {direction === 'From' ? t('swap.from') : t('swap.to')}
          </span>
          {accountAction}
          {!accountAction && hasAccountDetails && (
            <>
              {accountAddress ? (
                <span className="truncate font-mono text-xs text-muted" title={accountAddress}>
                  {formatSortAddress(accountAddress)}
                </span>
              ) : accountFallbackLabel ? (
                <span className="truncate text-muted">{accountFallbackLabel}</span>
              ) : null}
              {accountBadge &&
                (isFundingSource(accountBadge) ? (
                  <ZcashFundingBadge address={accountAddress} source={accountBadge} />
                ) : (
                  <ExecutionAccountBadge
                    mode={accountBadge === 'Public' ? 'main' : 'private'}
                    className="h-[17px] px-1.5"
                  />
                ))}
            </>
          )}
        </div>
        {balance !== undefined && (
          <div className="ml-auto flex min-w-0 max-w-[48%] shrink items-center gap-1">
            <span className="flex min-w-0 shrink items-center gap-1 text-xs font-medium text-muted">
              <span className="shrink-0">{t('send.balance')}</span>
              {balanceLoading ? (
                <BalanceSkeleton />
              ) : (
                <span
                  className="min-w-0 truncate text-right font-sans tabular-nums"
                  title={balance}
                >
                  {formatTokenQuantity(balance)}
                </span>
              )}
            </span>
            {onMaxClick && (
              <button
                type="button"
                onClick={onMaxClick}
                disabled={maxLoading || maxDisabled}
                aria-label={t('swap.useMax')}
                title={maxDisabled ? maxDisabledReason : t('swap.useMax')}
                className="inline-flex min-w-7 shrink-0 items-center justify-center text-xs font-medium text-foreground enabled:hover:text-primary disabled:opacity-50"
              >
                {maxLoading ? (
                  <Icon
                    icon="lucide:loader-circle"
                    width={12}
                    height={12}
                    className="animate-spin"
                  />
                ) : (
                  t('send.max')
                )}
              </button>
            )}
            {balanceHelp && <BalanceHelp kind="available" />}
          </div>
        )}
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onTokenSelect}
          disabled={tokenSelectLocked}
          aria-label={direction === 'From' ? t('swap.fromAsset') : t('swap.toAsset')}
          className="flex max-w-[55%] min-w-0 shrink-0 items-center gap-2 text-left transition-opacity enabled:hover:opacity-80"
        >
          <span className="size-[30px] shrink-0">
            <TokenIcon
              token={token || undefined}
              assetId={fallbackAssetId}
              symbol={symbol}
              blockchain={tokenBadgeBlockchain ?? blockchain}
              nativeReceipt={nativeReceipt}
              size={30}
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1 text-xl font-semibold leading-[26px]">
              <span className="min-w-0 truncate">{symbol || t('swap.select')}</span>
              {!tokenSelectLocked && (
                <Icon
                  icon="lucide:chevron-down"
                  width={16}
                  height={16}
                  className="shrink-0 text-muted"
                />
              )}
            </span>
            <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-4 text-muted">
              <span className="truncate">
                {blockchain
                  ? (tokenNetworkLabel ?? formatChainName(blockchain))
                  : t('swap.chooseNetwork')}
              </span>
              {zcashFundingSource && <ZcashFundingBadge source={zcashFundingSource} />}
            </span>
          </span>
        </button>

        {isReadOnly ? (
          <div className="min-w-0 flex-1 text-right">
            <div
              aria-live="polite"
              title={amount || undefined}
              className={cn(
                'flex h-[26px] items-center justify-end whitespace-nowrap font-sans text-xl font-semibold leading-[26px]',
                amount ? 'overflow-x-auto' : 'overflow-hidden',
                isAmountLoading && amount && 'swap-quote-shimmer'
              )}
            >
              {isAmountLoading && !amount ? (
                <>
                  <span className="sr-only">{t('swap.refreshingQuote')}</span>
                  <Skeleton className="h-5 w-20 max-w-full shrink-0" />
                </>
              ) : amount ? (
                formatTokenQuantity(amount)
              ) : (
                '—'
              )}
            </div>
            <div className="mt-0.5 flex h-4 min-w-0 items-center justify-end gap-1 text-xs leading-4 text-muted">
              {isAmountLoading && !amount ? (
                <Skeleton className="h-2.5 w-12 max-w-full shrink-0" />
              ) : (
                <span className="min-w-0 truncate">
                  {fiatValue ? formatFiatAmount(fiatValue, { showSign: true }) : '—'}
                </span>
              )}
            </div>
          </div>
        ) : (
          <label htmlFor={amountInputId} className="min-w-0 flex-1 cursor-text text-right">
            <AmountInput
              id={amountInputId}
              ref={amountField}
              autoFocus={autoFocusAmount}
              value={amount}
              decimals={decimals}
              onValueChange={value => onAmountChange?.(value)}
              placeholder="0"
              aria-label={direction === 'From' ? t('swap.fromAmount') : t('swap.toAmount')}
              aria-invalid={errorId ? true : undefined}
              aria-describedby={errorId}
              style={{ fontSize: amountFontSize }}
              className="w-full min-w-0 bg-transparent text-right font-sans font-semibold leading-[26px] outline-none placeholder:text-muted/60"
            />
            <p className="mt-0.5 truncate text-xs leading-4 text-muted">
              {fiatValue ? formatFiatAmount(fiatValue, { showSign: true }) : '—'}
            </p>
          </label>
        )}
      </div>
      {invalidDraft && (
        <TransactionNotice presentation="field" id={errorId} message={t('swap.invalidAmount')} />
      )}
      {pendingBalance != null && safeBig(pendingBalance).gt(0) && (
        <div className="mt-1 flex items-center justify-end gap-1 text-xs text-muted">
          <span title={t('portfolio.pendingAssetAmount', { amount: `${pendingBalance} ZEC` })}>
            {t('portfolio.pendingAssetAmount', {
              amount: `${formatTokenQuantity(pendingBalance)} ZEC`
            })}
          </span>
          <BalanceHelp kind="pending" />
        </div>
      )}
    </section>
  )
}

export function SwapDestinationPanel({
  canSwitchAssets,
  reverseUnavailableReason,
  switchingTokens = false,
  hideSwitchAssets = false,
  onSwitchAssets,
  ...cardProps
}: SwapDestinationPanelProps) {
  const { t } = useTranslation()
  const reverseReasonId = useId()
  return (
    <div className="relative border-t border-white/10 pt-2">
      {!hideSwitchAssets && (
        <span
          tabIndex={reverseUnavailableReason ? 0 : undefined}
          aria-label={reverseUnavailableReason ?? undefined}
          aria-describedby={reverseUnavailableReason ? reverseReasonId : undefined}
          className="group absolute -top-3.5 left-1/2 z-10 -translate-x-1/2"
        >
          <Button
            type="button"
            onClick={onSwitchAssets}
            disabled={!canSwitchAssets}
            aria-label={t('swap.switchAssets')}
            aria-busy={switchingTokens}
            className="size-7 rounded-md bg-[#373741] p-0 text-foreground hover:bg-popover disabled:opacity-40"
            variant="secondary"
          >
            <Icon
              icon={switchingTokens ? 'lucide:loader-circle' : 'lucide:arrow-down-up'}
              className={switchingTokens ? 'animate-spin' : undefined}
              width={16}
              height={16}
            />
          </Button>
          {reverseUnavailableReason && (
            <span
              id={reverseReasonId}
              role="tooltip"
              className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 w-48 -translate-x-1/2 rounded bg-popover p-2 text-center text-xs text-foreground opacity-0 shadow-md group-hover:opacity-100 group-focus:opacity-100"
            >
              {reverseUnavailableReason}
            </span>
          )}
        </span>
      )}
      <SwapAssetCard {...cardProps} direction="To" isReadOnly />
    </div>
  )
}

export function SwapInputView({
  tokenIn,
  tokenOut,
  tokenInAssetId,
  tokenOutAssetId,
  tokenInSymbol,
  tokenOutSymbol,
  catalogSymbols = false,
  isZecSource,
  isZecDestination,
  requiresRecipientAddress,
  canSwitchTokens,
  reverseUnavailableReason,
  switchingTokens = false,
  amountIn,
  amountDecimals,
  estimatedOut,
  fromFiat,
  toFiat,
  rate,
  providerName,
  routerName,
  providerAlternatives = [],
  showProviderCard = false,
  providerIsBestPrice = false,
  onSelectProviderRoute,
  onRefreshQuote,
  routesOpen,
  setRoutesOpen,
  topContent,
  hideAccountDetails = false,
  addressType,
  destinationIsConfidential = false,
  destinationAddress,
  spendableBalance,
  availableBalance,
  pendingBalance,
  recipientError,
  slippage,
  networkFee,
  networkFeeControl,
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
  destinationAssetLocked = false,
  sourceAssetLocked = false,
  hideSwitchAssets = false,
  hideReceiveAddress = false,
  actionLabel,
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
  onAdjustSlippage,
  onRetryQuote,
  retryQuoteLabel,
  onGetQuote
}: SwapInputViewProps) {
  const { t } = useTranslation()
  const amountErrorId = useId()
  const recipientErrorId = useId()
  const [showRefundAddress, setShowRefundAddress] = useState(false)
  const [recipientSelectorOpen, setRecipientSelectorOpen] = useState(false)
  const destinationBadge =
    destinationBadgeOverride ??
    (isZecDestination && !requiresRecipientAddress ? addressType : undefined)
  const balanceValidationMessage =
    hasInsufficientFunds && !recipientError && quoteError !== SWAP_PROVIDER_UNAVAILABLE
      ? (insufficientMessage ?? insufficientBalanceLabel(t, tokenIn?.symbol ?? tokenInSymbol))
      : undefined
  const hasQuoteDetails = Boolean(estimatedOut) && rate !== '...' && rate !== '0'
  const quoteNotice = getSwapQuoteNotice(quoteError, t)
  const suggestSlippage = quoteError === SWAP_SLIPPAGE_SUGGESTION
  const outputSymbol = (token: SwapToken | null | undefined, fallbackSymbol?: string) =>
    catalogSymbols
      ? formatSymbol(token?.symbol ?? fallbackSymbol)
      : formatSwapReceiveSymbol(token ?? { symbol: fallbackSymbol, assetId: tokenOutAssetId })
  const nearBalanceShortage = quoteError ? readNearBalanceShortage(quoteError) : null
  const providerNetworkFeeLabel =
    !networkFeeControl && isZecSource && networkFee !== undefined
      ? `${formatFeeAmount(networkFee)} ZEC`
      : null
  const providerFees =
    quoteFee || providerNetworkFeeLabel ? (
      <div className="mt-1.5 space-y-1.5 text-muted">
        {quoteFee && (
          <div className="flex justify-between gap-2">
            <span>{t('send.fee')}</span>
            <span className="text-right text-foreground">{quoteFee}</span>
          </div>
        )}
        {providerNetworkFeeLabel && (
          <div className="flex justify-between gap-2">
            <span>{t('send.networkFee')}</span>
            <span className="text-right text-foreground">{providerNetworkFeeLabel}</span>
          </div>
        )}
      </div>
    ) : undefined

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-2">
        {topContent}
        <div className="relative z-0">
          <SwapAssetCard
            direction="From"
            token={tokenIn}
            fallbackAssetId={tokenInAssetId}
            fallbackSymbol={tokenInSymbol}
            zcashFundingSource={isZecSource ? sourceZcashFundingSource : undefined}
            amount={amountIn}
            decimals={amountDecimals}
            fiatValue={fromFiat}
            accountAddress={hideAccountDetails ? undefined : sourceAddress}
            accountBadge={
              hideAccountDetails
                ? undefined
                : (sourceBadge ?? (isZecSource ? sourceZcashFundingSource : undefined))
            }
            accountAction={hideAccountDetails && !isZecSource ? undefined : sourceAccountAction}
            balance={isZecSource ? (availableBalance ?? spendableBalance) : spendableBalance}
            balanceHelp={isZecSource}
            pendingBalance={isZecSource ? pendingBalance : undefined}
            onTokenSelect={() => onSelectToken('in')}
            tokenSelectDisabled={sourceAssetsLoading}
            tokenSelectLocked={sourceAssetLocked}
            onAmountChange={onAmountInChange}
            autoFocusAmount={focusAmountOnMount}
            amountFocusToken={amountFocusToken}
            onMaxClick={onMaxClick}
            maxLoading={maxLoading}
            maxDisabled={maxDisabled}
            maxDisabledReason={maxDisabledReason}
            amountErrorId={balanceValidationMessage ? amountErrorId : undefined}
          />

          <SwapDestinationPanel
            canSwitchAssets={canSwitchTokens}
            reverseUnavailableReason={reverseUnavailableReason}
            switchingTokens={switchingTokens}
            hideSwitchAssets={hideSwitchAssets}
            onSwitchAssets={onSwitchTokens}
            token={tokenOut}
            fallbackAssetId={tokenOutAssetId}
            fallbackSymbol={tokenOutSymbol}
            displaySymbol={outputSymbol(tokenOut, tokenOutSymbol) || undefined}
            nativeReceipt={!catalogSymbols}
            zcashFundingSource={
              isZecDestination && !destinationIsConfidential ? addressType : undefined
            }
            tokenNetworkLabel={destinationIsConfidential ? 'NEAR Confidential' : undefined}
            amount={estimatedOut}
            fiatValue={toFiat}
            accountAddress={hideAccountDetails ? undefined : destinationAddress}
            accountBadge={hideAccountDetails ? undefined : destinationBadge}
            accountFallbackLabel={
              hideAccountDetails
                ? undefined
                : requiresRecipientAddress
                  ? t('swap.customAddress')
                  : t('onboarding.wallet')
            }
            accountAction={
              !hideAccountDetails &&
              !hideReceiveAddress &&
              tokenOut &&
              !destinationAssetsLoading ? (
                <button
                  type="button"
                  onClick={() => setRecipientSelectorOpen(true)}
                  aria-label={t('swap.chooseReceive')}
                  title={destinationAddress || t('swap.chooseReceive')}
                  className="flex min-w-0 items-center gap-1.5 text-xs transition-colors hover:text-primary"
                >
                  <span className="min-w-0 truncate font-mono text-xs text-muted">
                    {destinationAddress
                      ? formatSortAddress(destinationAddress)
                      : requiresRecipientAddress
                        ? t('swap.customAddress')
                        : t('onboarding.wallet')}
                  </span>
                  {destinationBadge &&
                    (isFundingSource(destinationBadge) ? (
                      <ZcashFundingBadge address={destinationAddress} source={destinationBadge} />
                    ) : destinationBadge === 'Public' || destinationBadge === 'Incognito' ? (
                      <ExecutionAccountBadge
                        mode={destinationBadge === 'Public' ? 'main' : 'private'}
                        className="h-[17px] px-1.5"
                      />
                    ) : (
                      <span className="shrink-0 rounded bg-white/7 px-1.5 text-[10px] font-medium leading-[17px] text-muted">
                        {destinationBadge}
                      </span>
                    ))}
                  <Icon icon="lucide:chevron-down" width={12} height={12} className="shrink-0" />
                </button>
              ) : undefined
            }
            onTokenSelect={() => onSelectToken('out')}
            tokenSelectDisabled={destinationAssetsLoading}
            tokenSelectLocked={destinationAssetLocked}
            isAmountLoading={isQuoting}
          />
        </div>

        {showProviderCard && providerName && tokenOut && (
          <SwapProviderCard
            slippage={slippage}
            providerName={providerName}
            routerName={routerName}
            outputAmount={estimatedOut}
            outputSymbol={outputSymbol(tokenOut)}
            isBestPrice={providerIsBestPrice}
            action={
              providerAlternatives.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setRoutesOpen(true)}
                  className="flex items-center gap-1 text-muted hover:text-foreground"
                  aria-label={t('swap.chooseProvider', { count: providerAlternatives.length + 1 })}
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
                  aria-label={t('swap.refreshProvider')}
                  title={t('swap.refreshProvider')}
                >
                  <Icon
                    icon="lucide:refresh-cw"
                    width={14}
                    className={isQuoting ? 'animate-spin' : undefined}
                  />
                </button>
              )
            }
            details={providerFees}
          />
        )}
        {networkFeeControl}

        {onEnableReceiveNetwork && (
          <Button
            type="button"
            variant="ghost"
            onClick={onEnableReceiveNetwork}
            className="mt-1 h-8 px-1 text-xs text-primary"
          >
            {t('swap.enableNetwork')}
          </Button>
        )}

        {!hideReceiveAddress &&
          onRecipientAddressChange &&
          tokenOut &&
          (requiresRecipientAddress || recipientError) && (
            <div className="mt-2">
              {destinationAssetsLoading ? (
                <ReceiveAddressSkeleton />
              ) : (
                <div>
                  <SendRecipientInputCard
                    id="swap-recipient-inline"
                    label={t('swap.receiveAt')}
                    variant="filled"
                    value={destinationAddress ?? ''}
                    placeholder={t('onboarding.networkAddress', {
                      network: formatChainName(tokenOut.blockchain)
                    })}
                    onChange={onRecipientAddressChange}
                    onSelectRecipient={onSelectRecipientFromWallet}
                    invalid={Boolean(recipientError)}
                    describedBy={
                      recipientError && !recipientSelectorOpen ? recipientErrorId : undefined
                    }
                  />
                </div>
              )}
            </div>
          )}

        {hasQuoteDetails && !showProviderCard && (
          <div className="mt-3 space-y-2 rounded-lg border border-white/15 px-2.5 py-2.5 text-xs font-medium leading-4">
            {providerName && !showProviderCard && (
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="text-muted">{t('send.provider')}</span>
                <RouteProviderLabel router={providerName} routerName={routerName} />
              </div>
            )}
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="shrink-0 text-muted">{t('swap.rate')}</span>
              <span
                className="min-w-0 truncate text-right"
                title={`1 ${formatSymbol(tokenIn?.symbol)} = ${rate} ${outputSymbol(tokenOut)}`}
              >
                1 {formatSymbol(tokenIn?.symbol) || '—'} = {formatTokenQuantity(rate)}{' '}
                {outputSymbol(tokenOut) || '—'}
              </span>
            </div>
            {networkFee && isZecSource && !showProviderCard && !networkFeeControl && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">{t('send.networkFee')}</span>
                <span>
                  {feeIsApproximate ? '≈ ' : ''}
                  {formatFeeAmount(networkFee)} ZEC
                </span>
              </div>
            )}
            {walletManagedRefundAddress && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowRefundAddress(value => !value)}
                  aria-expanded={showRefundAddress}
                  className="flex w-full items-center justify-between text-muted hover:text-foreground"
                >
                  <span>{t('swap.refundAddress')}</span>
                  <Icon
                    icon="lucide:chevron-down"
                    width={12}
                    height={12}
                    className={cn('transition-transform', showRefundAddress && 'rotate-180')}
                  />
                </button>
                {showRefundAddress && (
                  <p
                    className="mt-1 break-all font-mono text-xs font-normal"
                    title={walletManagedRefundAddress}
                  >
                    {walletManagedRefundAddress}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        {balanceValidationMessage ? (
          <TransactionNotice
            id={amountErrorId}
            message={balanceValidationMessage}
            tone="warning"
            role="alert"
            className="mt-2"
          />
        ) : recipientError ? (
          !recipientSelectorOpen && (
            <TransactionNotice id={recipientErrorId} message={recipientError} className="mt-2" />
          )
        ) : catalogError ? (
          <TransactionNotice
            message={t('swap.loadTokensFailed')}
            onRetry={onRetryTokenCatalog}
            className="mt-2"
          />
        ) : !isQuoting && isNearAccessKeyUnavailableMessage(quoteError) ? (
          <NearAccessKeyUnavailableNotice message={quoteError} className="mt-2" />
        ) : !isQuoting && (suggestSlippage || quoteError === SWAP_APPROVAL_FAILED) ? (
          <TransactionNotice
            message={t('swap.unableToSwap')}
            tone={suggestSlippage ? 'warning' : 'error'}
            onRetry={suggestSlippage ? onAdjustSlippage : onRetryQuote}
            retryLabel={suggestSlippage ? t('swap.tryAdjustingSlippage') : undefined}
            className="mt-2"
          />
        ) : !isQuoting && quoteError ? (
          <TransactionNotice
            message={
              nearBalanceShortage
                ? presentNearBalanceShortage(quoteError, t)
                : (quoteNotice ?? quoteError)
            }
            tone={
              nearBalanceShortage
                ? 'warning'
                : quoteNotice
                  ? 'muted'
                  : onRetryQuote
                    ? 'warning'
                    : 'error'
            }
            onRetry={
              nearBalanceShortage || quoteError === NO_SWAP_ROUTE_NOTICE ? undefined : onRetryQuote
            }
            retryLabel={retryQuoteLabel}
            className="mt-2"
          />
        ) : null}
      </div>

      <div className="page-footer">
        {actionStatus}
        <Button
          onClick={onGetQuote}
          disabled={!canGetQuote || hasInsufficientFunds || actionLoading}
          isLoading={isQuoting || actionLoading}
          className="h-[45px] w-full text-base font-semibold leading-[21px] text-black"
        >
          {actionLabel ?? t('portfolio.swap')}
        </Button>
      </div>

      <Dialog
        open={recipientSelectorOpen && !hideReceiveAddress}
        onOpenChange={setRecipientSelectorOpen}
      >
        <DialogContent position="bottom" scroll="body" className="gap-0 p-0" showCloseButton>
          <DialogHeader className="shrink-0 px-5 pb-4 pt-5 text-left">
            <DialogTitle className="text-sm">{t('swap.receiveAt')}</DialogTitle>
          </DialogHeader>
          {tokenOut && onRecipientAddressChange && (
            <div className="min-h-0 overflow-y-auto px-5">
              <SendRecipientInputCard
                id="swap-recipient"
                label={t('portfolio.address')}
                variant="filled"
                value={destinationAddress ?? ''}
                placeholder={t('onboarding.networkAddress', {
                  network: formatChainName(tokenOut.blockchain)
                })}
                onChange={onRecipientAddressChange}
                autoFocus
                onSelectRecipient={
                  onSelectRecipientFromWallet
                    ? () => {
                        setRecipientSelectorOpen(false)
                        window.requestAnimationFrame(() => onSelectRecipientFromWallet())
                      }
                    : undefined
                }
                invalid={Boolean(recipientError)}
                describedBy={recipientError ? recipientErrorId : undefined}
              />
              {recipientError && (
                <TransactionNotice
                  id={recipientErrorId}
                  message={recipientError}
                  className="mt-2"
                />
              )}
            </div>
          )}
          <DialogFooter className="p-5">
            <Button type="button" onClick={() => setRecipientSelectorOpen(false)}>
              {t('common.done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={routesOpen && showProviderCard && providerAlternatives.length > 0}
        onOpenChange={setRoutesOpen}
      >
        <DialogContent
          position="bottom"
          scroll="body"
          className="gap-0 bg-popover p-0"
          showCloseButton
        >
          <DialogHeader className="shrink-0 px-5 pb-4 pt-5 text-left">
            <DialogTitle className="text-base">{t('send.provider')}</DialogTitle>
          </DialogHeader>
          <button
            type="button"
            onClick={() => {
              setRoutesOpen(false)
              onRefreshQuote?.()
            }}
            disabled={!onRefreshQuote || isQuoting}
            aria-label={t('swap.refreshProviders')}
            title={t('swap.refreshProviders')}
            className="wallet-interactive absolute right-12 top-4 flex size-8 items-center justify-center rounded-md text-muted hover:text-foreground disabled:opacity-50"
          >
            <Icon icon="lucide:refresh-cw" width={17} />
          </button>
          <div className="min-h-0 space-y-3 overflow-y-auto px-4 pb-5">
            {providerName && (
              <div className="min-h-[98px] rounded-lg border border-primary bg-white/5 px-3 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <RouteProviderLabel
                    router={providerName}
                    routerName={routerName}
                    size={28}
                    className="text-sm font-medium"
                  />
                  {providerIsBestPrice && (
                    <span className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success">
                      {t('swap.bestPrice')}
                    </span>
                  )}
                  <span
                    className="ml-auto min-w-0 truncate text-right text-sm font-medium"
                    title={`${estimatedOut} ${outputSymbol(tokenOut)}`}
                  >
                    {formatTokenQuantity(estimatedOut)} {outputSymbol(tokenOut)}
                  </span>
                </div>
                {providerFees}
              </div>
            )}
            {providerAlternatives.map(route => (
              <button
                key={route.index}
                type="button"
                onClick={() => {
                  setRoutesOpen(false)
                  onSelectProviderRoute?.(route.index)
                }}
                className="wallet-interactive min-h-[98px] w-full rounded-lg border border-white/10 bg-white/5 px-3 py-3 text-left hover:border-white/30"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <RouteProviderLabel
                    router={route.router}
                    routerName={route.routerName}
                    size={28}
                    className="text-sm font-medium"
                  />
                  {route.isBestPrice && (
                    <span className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success">
                      {t('swap.bestPrice')}
                    </span>
                  )}
                  <span className="ml-auto min-w-0 truncate text-right text-sm font-medium">
                    {tokenOut
                      ? formatTokenQuantity(
                          formatBaseUnitDecimalAmount(route.estimatedOut, tokenOut.decimals)
                        )
                      : '—'}{' '}
                    {outputSymbol(tokenOut)}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
