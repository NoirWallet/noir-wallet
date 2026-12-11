import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import type { FundingSource } from '@/types'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { formatChainName, formatSortAddress, formatSymbol } from '@/lib/format'
import { formatFiatAmount, formatTokenQuantity } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import { safeBig } from '@/lib/big'
import { shouldDeferSwapAmountFocus } from '@/popup/pages/swap/model/page-model'
import { getSwapCatalogChainForAsset } from '@/popup/pages/swap/model/catalog-loading'
import { ExecutionAccountBadge } from '@/popup/components/account/ExecutionAccountSelector'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { BalanceHelp } from '@/popup/components/transaction/BalanceHelp'
import { BalanceSkeleton, Skeleton } from '@/popup/components/ui/skeleton'

export interface SwapAssetSide {
  token: NearIntentsToken | null
  fallbackAssetId?: string
  fallbackSymbol?: string
  displaySymbol?: string
  tokenBadgeBlockchain?: string
  tokenNetworkLabel?: string
  zcashFundingSource?: FundingSource
  amount: string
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
  isAmountLoading?: boolean
  isEstimatedAmount?: boolean
  amountErrorId?: string
  balanceHelp?: boolean
  pendingBalance?: string
}

export type SwapAssetFrom = SwapAssetSide
export type SwapAssetTo = SwapAssetSide

interface SwapAssetCardProps extends SwapAssetSide {
  direction: 'From' | 'To'
  isReadOnly?: boolean
}

function SwapAssetCardSkeleton({ direction }: { readonly direction: 'From' | 'To' }) {
  return (
    <section
      className="min-h-[126px] py-3"
      role="status"
      aria-label={`Loading ${direction.toLowerCase()} assets`}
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
  isEstimatedAmount = false,
  amountErrorId,
  balanceHelp = false,
  pendingBalance
}: SwapAssetCardProps) {
  const hasAccountDetails = Boolean(accountAddress || accountFallbackLabel || accountBadge)
  const amountField = useRef<HTMLInputElement>(null)
  const amountInputId = useId()
  const [amountFontSize, setAmountFontSize] = useState(20)
  useLayoutEffect(() => {
    if (isReadOnly || amountFocusToken === undefined) return
    if (shouldDeferSwapAmountFocus(document.activeElement)) return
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
            {direction}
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
              {!accountAction &&
                accountBadge &&
                (accountBadge === 'Confidential' ||
                accountBadge === 'Incognito' ||
                accountBadge === 'Public' ? (
                  <ExecutionAccountBadge
                    mode={accountBadge === 'Public' ? 'main' : 'private'}
                    className="h-[17px] px-1.5"
                  />
                ) : (
                  <span
                    className={cn(
                      'shrink-0 rounded px-1.5 text-[10px] font-medium leading-[17px]',
                      accountBadge === 'Shield'
                        ? 'bg-success/10 text-success'
                        : 'bg-white/7 text-muted'
                    )}
                  >
                    {accountBadge}
                  </span>
                ))}
            </>
          )}
        </div>
        {balance !== undefined && (
          <div className="ml-auto flex min-w-0 max-w-[48%] shrink items-center gap-1">
            <span className="flex min-w-0 shrink items-center gap-1 text-xs font-medium text-muted">
              <span className="shrink-0">Bal.</span>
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
                aria-label="Use maximum balance"
                title={maxDisabled ? maxDisabledReason : 'Use maximum balance'}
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
                  'Max'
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
          aria-label={`${direction} asset`}
          className="flex max-w-[55%] min-w-0 shrink-0 items-center gap-2 text-left transition-opacity enabled:hover:opacity-80"
        >
          <span className="size-[30px] shrink-0">
            <TokenIcon
              token={token || undefined}
              assetId={fallbackAssetId}
              symbol={symbol}
              blockchain={tokenBadgeBlockchain ?? blockchain}
              size={30}
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1 text-xl font-semibold leading-[26px]">
              <span className="min-w-0 truncate">{symbol || 'Select'}</span>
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
                {blockchain ? (tokenNetworkLabel ?? formatChainName(blockchain)) : 'Choose network'}
              </span>
              {zcashFundingSource && <ZcashFundingBadge source={zcashFundingSource} />}
            </span>
          </span>
        </button>

        {isReadOnly ? (
          <div className="min-w-0 flex-1 text-right">
            <div
              aria-live="polite"
              aria-label={isEstimatedAmount && amount ? `Estimated output: ${amount}` : undefined}
              title={amount || undefined}
              className={cn(
                'flex h-[26px] items-center justify-end whitespace-nowrap font-sans text-xl font-semibold leading-[26px]',
                amount ? 'overflow-x-auto' : 'overflow-hidden',
                isEstimatedAmount && 'text-muted',
                isAmountLoading && amount && 'swap-quote-shimmer'
              )}
            >
              {isAmountLoading && !amount ? (
                <>
                  <span className="sr-only">Refreshing quote</span>
                  <Skeleton className="h-5 w-20 max-w-full shrink-0" />
                </>
              ) : amount ? (
                <>
                  {isEstimatedAmount && <span aria-hidden="true">≈ </span>}
                  {formatTokenQuantity(amount)}
                </>
              ) : (
                '—'
              )}
            </div>
            <div className="mt-0.5 flex h-4 min-w-0 items-center justify-end gap-1 text-xs leading-4 text-muted">
              {isAmountLoading && !amount ? (
                <Skeleton className="h-2.5 w-12 max-w-full shrink-0" />
              ) : (
                <>
                  {isAmountLoading && isEstimatedAmount && (
                    <Skeleton className="h-2 w-3 shrink-0" />
                  )}
                  <span className="min-w-0 truncate">
                    {fiatValue
                      ? `${isEstimatedAmount ? '≈' : ''}${formatFiatAmount(fiatValue, { showSign: true })}`
                      : isEstimatedAmount
                        ? 'Estimated'
                        : '—'}
                  </span>
                </>
              )}
            </div>
          </div>
        ) : (
          <label htmlFor={amountInputId} className="min-w-0 flex-1 cursor-text text-right">
            <input
              id={amountInputId}
              ref={amountField}
              type="text"
              autoFocus={autoFocusAmount}
              inputMode="decimal"
              value={amount}
              onChange={event => onAmountChange?.(event.target.value.replace(/[^0-9.]/g, ''))}
              placeholder="0"
              aria-label={`${direction} amount`}
              aria-invalid={amountErrorId ? true : undefined}
              aria-describedby={amountErrorId}
              style={{ fontSize: amountFontSize }}
              className="w-full min-w-0 bg-transparent text-right font-sans font-semibold leading-[26px] outline-none placeholder:text-muted/60"
            />
            <p className="mt-0.5 truncate text-xs leading-4 text-muted">
              {fiatValue ? formatFiatAmount(fiatValue, { showSign: true }) : '—'}
            </p>
          </label>
        )}
      </div>
      {pendingBalance != null && safeBig(pendingBalance).gt(0) && (
        <div className="mt-1 flex items-center justify-end gap-1 text-xs text-muted">
          <span title={`${pendingBalance} ZEC pending`}>
            {formatTokenQuantity(pendingBalance)} ZEC pending
          </span>
          <BalanceHelp kind="pending" />
        </div>
      )}
    </section>
  )
}
