import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { useState, type ReactNode } from 'react'
import { Button } from '@/popup/components/ui/button'
import { NearAccessKeyUnavailableNotice } from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'
import { isNearAccessKeyUnavailableMessage } from '@/popup/pages/near/access-keys/near-access-key-unavailable'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { formatChainName, formatSortAddress, formatSymbol } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { cn } from '@/lib/utils'
import {
  formatAmount,
  formatFiatAmount,
  formatPercentage,
  formatTokenQuantity
} from '@/lib/number-format'

import type { FeeTier } from '@/config/fee'
import { isSwapAwaitingBroadcastMessage } from '@/services/swap/rhea/rhea-swap-client'
import type { SwapReviewReason } from '../swap-state'
import { insufficientBalanceLabel, localizedQuoteAction } from '@/popup/components/swap/swap-copy'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { RouteProviderLabel } from '@/popup/components/transaction/RouteProviderLabel'
import type { RheaSwapProviderView } from '@/core/swap/rhea-quote-view'
import { ReviewDownTriangle } from '@/popup/components/transaction/TransactionReviewView'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'

import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import {
  presentNearBalanceShortage,
  readNearBalanceShortage
} from '@/services/swap/swap-quote-error-message'
import { presentSigningTimeout } from '@/services/hardware/signing-error'
import type { GasStationSubmissionAmount } from '@/popup/pages/gas-station/gas-panel/submission'
import type { FundingSource } from '@/types/wallet'
import { isFundingSource } from '@/core/zcash/address'

export function SwapReviewHeader({
  title,
  sending,
  onClose
}: {
  readonly title: string
  readonly sending: boolean
  readonly onClose: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex h-14 shrink-0 items-center justify-between bg-background px-5">
      <h1 className="min-w-0 truncate text-lg font-medium leading-[23px]">{title}</h1>
      <button
        type="button"
        aria-label={t('common.close')}
        disabled={sending}
        onClick={onClose}
        className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background hover:bg-accent"
      >
        <Icon icon="lucide:x" width={22} height={22} />
      </button>
    </div>
  )
}

export interface SwapReviewAccount {
  readonly name?: string
  readonly address?: string
  readonly badge?: 'Public' | 'Incognito' | 'Confidential' | FundingSource
}

interface SwapReviewViewProps {
  tokenIn: SwapToken
  tokenOut: SwapToken
  /** Public swap shows the catalog symbol. Cross-chain receive still labels wrap.near as NEAR. */
  catalogSymbols?: boolean
  amountIn: string
  amountOut: string
  recipient: string
  recipientLabel?: string
  fromFiat: string
  toFiat: string
  /** Output token units received for one input token unit. */
  rate?: string
  quoteAcceptanceLabel?: string
  quoteChanges?: ReactNode
  confirmDisabled?: boolean
  onAcceptNewPrice?: () => void
  onRefreshQuote: () => void
  quoteExpired?: boolean
  quoteRefreshing?: boolean
  provider?: RheaSwapProviderView
  sendMethod?: string
  sourceAccount?: SwapReviewAccount
  destinationAccount?: SwapReviewAccount
  slippage: number
  onCancel?: () => void
  onConfirm: () => void
  minAmountOut: string
  priceImpact: number | undefined
  arrivalEstimate?: string
  isLoading?: boolean
  submitting?: boolean
  submissionTitle?: string
  submissionDescription?: string
  /** Shown instead of the transaction amount during submission. */
  submissionAmount?: GasStationSubmissionAmount
  appFee?: { readonly sourceAmountRaw: string; readonly bps: number }
  preparationError?: string | null
  reviewReason?: SwapReviewReason
  onRetryPreparation?: () => void
  feeTier?: FeeTier
  onFeeTierChange?: (tier: FeeTier) => void
  feeByTier?: Record<FeeTier, number | null>
  feeLoadingByTier?: Record<FeeTier, boolean>
  feeLoading?: boolean
  feeUnavailable?: boolean
  feeError?: boolean
  onRetryFee: () => void
  fundingSource?: FundingSource
  sourceNetworkFee?: { readonly amount: string; readonly symbol: string } | null
  combinedNetworkFee?: { readonly amount: string; readonly symbol: string }
  sourceFeeControl?: ReactNode
  sourceTransferDetails?: {
    readonly network: string
    readonly chainIcon: string
    readonly sender: string
    readonly executionTarget: {
      readonly label: 'Deposit address' | 'Contract'
      readonly address: string
    } | null
  } | null
  destinationDetails?: { readonly network: string; readonly chainIcon?: string }
  approvalDetails?: {
    readonly spender: string
    readonly amount: string
    readonly symbol: string
  }
  hasSigningReview?: boolean
  signingActionLabel?: string
  confirmLabel?: string
  /** Selected amount exceeds the spendable balance. Fee payer shortages use `feeNotice`. */
  insufficient?: boolean
  insufficientSymbol?: string
  insufficientMessage?: string
  /** Balance notice for the selected fee payer (native token or Gas Station). */
  feeNotice?: string | null
  actionStatus?: ReactNode
}

export function SwapReviewView({
  tokenIn,
  tokenOut,
  catalogSymbols = false,
  amountIn,
  amountOut,
  recipient,
  recipientLabel,
  minAmountOut,
  priceImpact,
  arrivalEstimate,
  fromFiat,
  toFiat,
  rate,
  quoteAcceptanceLabel,
  quoteChanges,
  confirmDisabled,
  onAcceptNewPrice,
  onRefreshQuote,
  quoteExpired,
  quoteRefreshing,
  provider,
  sendMethod,
  sourceAccount,
  destinationAccount,
  slippage,
  onCancel,
  onConfirm,
  isLoading,
  submitting,
  submissionTitle,
  submissionDescription,
  submissionAmount,
  appFee,
  preparationError,
  reviewReason,
  onRetryPreparation,
  feeTier,
  onFeeTierChange,
  feeByTier,
  feeLoadingByTier,
  feeLoading,
  feeUnavailable,
  feeError,
  onRetryFee,
  fundingSource,
  sourceNetworkFee,
  combinedNetworkFee,
  sourceFeeControl,
  sourceTransferDetails,
  destinationDetails,
  approvalDetails,
  hasSigningReview,
  signingActionLabel,
  confirmLabel,
  insufficient,
  insufficientSymbol = tokenIn.symbol,
  insufficientMessage,
  feeNotice,
  actionStatus
}: SwapReviewViewProps) {
  const { t } = useTranslation()
  const [showMore, setShowMore] = useState(false)
  const nearBalanceShortage =
    reviewReason === 'near-shortage' ||
    (preparationError && readNearBalanceShortage(preparationError))
  const keyUnavailable = isNearAccessKeyUnavailableMessage(preparationError)
  const awaitingBroadcast =
    reviewReason === 'awaitingBroadcast' ||
    (!reviewReason && preparationError && isSwapAwaitingBroadcastMessage(preparationError))
  const [showApprovalDetails, setShowApprovalDetails] = useState(false)
  const sourceAddress = sourceAccount?.address ?? sourceTransferDetails?.sender
  const sourceNetwork = sourceTransferDetails?.network ?? formatChainName(tokenIn.blockchain)
  const destinationNetwork = destinationDetails?.network ?? formatChainName(tokenOut.blockchain)
  const sourceBadge = sourceAccount?.badge ?? fundingSource
  const reviewFeeInteractive = Boolean(
    sourceFeeControl || (feeTier && onFeeTierChange && feeByTier)
  )
  const actionLabel = combinedNetworkFee
    ? t('swap.approveSwap')
    : hasSigningReview
      ? (signingActionLabel ?? t('swap.signOrder'))
      : approvalDetails
        ? t('swap.approveToken')
        : (confirmLabel ?? t('portfolio.swap'))
  const checkingStatus = reviewReason === 'statusPending' || reviewReason === 'statusUnavailable'
  const retryConfirmation = reviewReason === 'reviewAndRetry'
  const primaryAction = checkingStatus
    ? {
        confirmLabel: t('send.checkStatus'),
        onConfirm,
        confirmDisabled: submitting,
        confirmTone: undefined
      }
    : localizedQuoteAction(t, {
        confirmLabel: actionLabel,
        onConfirm,
        confirmDisabled:
          insufficient ||
          feeUnavailable ||
          (Boolean(preparationError) && !retryConfirmation) ||
          quoteExpired ||
          confirmDisabled,
        refresh: awaitingBroadcast
          ? undefined
          : preparationError &&
              !retryConfirmation &&
              onRetryPreparation &&
              !nearBalanceShortage &&
              !keyUnavailable
            ? { onClick: onRetryPreparation, retry: true }
            : quoteExpired
              ? { onClick: onRefreshQuote }
              : feeError
                ? { onClick: onRetryFee, retry: true }
                : undefined,
        accept:
          quoteAcceptanceLabel && onAcceptNewPrice
            ? { label: quoteAcceptanceLabel, onClick: onAcceptNewPrice }
            : undefined
      })

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-6">
        {submitting ? (
          <div>
            {submissionTitle ? (
              <div className="px-1 pb-3">
                <div className="text-base font-medium">{submissionTitle}</div>
                {submissionDescription ? (
                  <div className="mt-1 text-sm text-muted">{submissionDescription}</div>
                ) : null}
              </div>
            ) : null}
            <DetailItem label={t('send.amount')}>
              {submissionAmount ? (
                <AmountDisplay
                  value={submissionAmount.value}
                  symbol={submissionAmount.symbol}
                  profile="fee"
                />
              ) : (
                <AmountDisplay value={amountIn} symbol={formatSymbol(tokenIn.symbol)} prefix="−" />
              )}
            </DetailItem>
            <DetailItem label={t('activity.expected')}>
              <AmountDisplay
                value={amountOut}
                symbol={
                  catalogSymbols ? formatSymbol(tokenOut.symbol) : formatSwapReceiveSymbol(tokenOut)
                }
              />
            </DetailItem>
          </div>
        ) : (
          <div className="space-y-3 px-1">
            <QuoteAssetRow
              direction="pay"
              loading={quoteRefreshing}
              token={tokenIn}
              amount={amountIn}
              fiatValue={fromFiat}
            />
            <div className="flex h-3 items-center pl-4 text-muted/60" aria-hidden="true">
              <ReviewDownTriangle />
            </div>
            <QuoteAssetRow
              direction="receive"
              token={tokenOut}
              amount={amountOut}
              fiatValue={toFiat}
              loading={quoteRefreshing}
              catalogSymbols={catalogSymbols}
            />
          </div>
        )}

        <div className="mt-5 border-t border-border/60">
          <DetailItem label={t('send.network')}>
            <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
              <span className="inline-flex items-center gap-1.5">
                <ChainIcon
                  chain={sourceTransferDetails?.chainIcon ?? tokenIn.blockchain}
                  alt=""
                  showTooltip={false}
                  className="size-4 shrink-0 rounded-[4px]"
                />
                {sourceNetwork}
              </span>
              {destinationNetwork !== sourceNetwork && (
                <>
                  <Icon icon="lucide:arrow-right" width={12} className="shrink-0 text-muted" />
                  <span className="inline-flex items-center gap-1.5">
                    <ChainIcon
                      chain={destinationDetails?.chainIcon ?? tokenOut.blockchain}
                      alt=""
                      showTooltip={false}
                      className="size-4 shrink-0 rounded-[4px]"
                    />
                    {destinationNetwork}
                  </span>
                </>
              )}
            </span>
          </DetailItem>
          {sendMethod ? (
            <DetailItem label={t('swap.sendMethod')}>{sendMethod}</DetailItem>
          ) : (
            <DetailItem label={t('swap.rate')}>
              {quoteRefreshing ? (
                <span className="inline-block h-4 w-32 animate-pulse rounded bg-card" />
              ) : rate ? (
                <span className="inline-flex max-w-full flex-col items-end gap-0.5 tabular-nums">
                  <span>
                    1 {formatSymbol(tokenIn.symbol)} = {formatTokenQuantity(rate)}{' '}
                    {catalogSymbols
                      ? formatSymbol(tokenOut.symbol)
                      : formatSwapReceiveSymbol(tokenOut)}
                  </span>
                </span>
              ) : (
                '—'
              )}
            </DetailItem>
          )}
          <DetailItem label={t('swap.minimumReceive')}>
            {quoteRefreshing ? (
              <span className="inline-block h-4 w-24 animate-pulse rounded bg-card" />
            ) : (
              <AmountDisplay
                value={formatAmount(minAmountOut, tokenOut.decimals)}
                symbol={
                  catalogSymbols ? formatSymbol(tokenOut.symbol) : formatSwapReceiveSymbol(tokenOut)
                }
                className="font-sans tabular-nums"
              />
            )}
          </DetailItem>
          {appFee && appFee.bps > 0 && (
            <DetailItem label={t('send.fee')}>
              <QuoteFeeAmount
                sourceAmountRaw={appFee.sourceAmountRaw}
                decimals={tokenIn.decimals}
                symbol={tokenIn.symbol}
                bps={appFee.bps}
              />
            </DetailItem>
          )}
          {combinedNetworkFee && (
            <DetailItem label={t('send.networkFee')}>
              <AmountDisplay
                value={combinedNetworkFee.amount}
                symbol={combinedNetworkFee.symbol}
                profile="fee"
              />
            </DetailItem>
          )}
          {!combinedNetworkFee && !reviewFeeInteractive && sourceNetworkFee && (
            <DetailItem label={approvalDetails ? 'Approval network fee' : 'Network fee'}>
              {quoteRefreshing ? (
                <span className="inline-block h-4 w-24 animate-pulse rounded bg-card" />
              ) : (
                (sourceFeeControl ?? (
                  <AmountDisplay
                    value={sourceNetworkFee.amount}
                    symbol={sourceNetworkFee.symbol}
                    profile="fee"
                    className="font-sans tabular-nums"
                  />
                ))
              )}
            </DetailItem>
          )}
          {provider && (
            <DetailItem label={t('send.provider')}>
              <RouteProviderLabel provider={provider} compact />
            </DetailItem>
          )}
          <div className="flex items-center justify-between gap-3 py-2">
            <button
              type="button"
              className="inline-flex min-h-8 items-center gap-1 text-sm text-muted hover:text-foreground"
              onClick={() => setShowMore(value => !value)}
              aria-expanded={showMore}
            >
              {showMore ? t('swap.showLess') : t('swap.showMore')}
              <Icon icon={showMore ? 'lucide:chevron-up' : 'lucide:chevron-down'} width={14} />
            </button>
          </div>
          <div hidden={!showMore}>
            {sourceAddress && (
              <DetailItem label={t('swap.usedAccount')}>
                <SwapReviewParty
                  account={{ ...sourceAccount, address: sourceAddress, badge: sourceBadge }}
                  chain={{
                    name: sourceNetwork,
                    icon: sourceTransferDetails?.chainIcon ?? tokenIn.blockchain
                  }}
                />
              </DetailItem>
            )}
            {(reviewFeeInteractive || combinedNetworkFee || !sourceNetworkFee) && (
              <DetailItem label={approvalDetails ? t('swap.approvalFee') : t('send.networkFee')}>
                {quoteRefreshing ? (
                  <span className="inline-block h-4 w-24 animate-pulse rounded bg-card" />
                ) : sourceFeeControl ? (
                  sourceFeeControl
                ) : sourceNetworkFee ? (
                  <AmountDisplay
                    value={sourceNetworkFee.amount}
                    symbol={sourceNetworkFee.symbol}
                    profile="fee"
                    className="font-sans tabular-nums"
                  />
                ) : feeTier && onFeeTierChange && feeByTier ? (
                  <NetworkFeeTierPicker
                    chainFamily="zcash"
                    tier={feeTier}
                    onTierChange={onFeeTierChange}
                    feeByTier={feeByTier}
                    loadingByTier={feeLoadingByTier}
                    loading={feeLoading}
                    hideLabel
                  />
                ) : (
                  '—'
                )}
              </DetailItem>
            )}
            <DetailItem label={recipientLabel ?? t('send.recipient')}>
              <SwapReviewParty
                account={{ ...destinationAccount, address: recipient }}
                chain={{
                  name: destinationNetwork,
                  icon: destinationDetails?.chainIcon ?? tokenOut.blockchain
                }}
                fullAddress
              />
            </DetailItem>
            <DetailItem label={t('swap.priceImpact')}>
              <span className={(priceImpact ?? 0) > 5 ? 'text-danger' : undefined}>
                {priceImpact === undefined ? '—' : formatPercentage(priceImpact)}
              </span>
            </DetailItem>
            <DetailItem label={t('swap.slippageTolerance')}>
              <span>{slippage}%</span>
            </DetailItem>

            {arrivalEstimate && (
              <DetailItem label={t('swap.estimatedTime')}>
                <span>{arrivalEstimate}</span>
              </DetailItem>
            )}

            {sourceTransferDetails && (
              <>
                {sourceAddress !== sourceTransferDetails.sender && (
                  <DetailItem label={t('swap.sourceWallet')}>
                    <span className="inline-flex min-w-0 items-center justify-end gap-2">
                      <ChainIcon
                        chain={sourceTransferDetails.chainIcon}
                        alt={sourceTransferDetails.network}
                        title={sourceTransferDetails.network}
                        className="size-4 shrink-0 rounded-full"
                      />
                      <span title={sourceTransferDetails.sender} className="text-xs">
                        {formatSortAddress(sourceTransferDetails.sender)}
                      </span>
                    </span>
                  </DetailItem>
                )}
                {sourceTransferDetails.executionTarget && (
                  <DetailItem label={sourceTransferDetails.executionTarget.label}>
                    <span title={sourceTransferDetails.executionTarget.address} className="text-xs">
                      {formatSortAddress(sourceTransferDetails.executionTarget.address)}
                    </span>
                  </DetailItem>
                )}
              </>
            )}
          </div>

          {approvalDetails && (
            <div className="border-b border-border/60">
              <button
                type="button"
                onClick={() => setShowApprovalDetails(value => !value)}
                aria-expanded={showApprovalDetails}
                className="flex w-full items-center justify-between gap-3 py-3 text-sm"
              >
                <span className="shrink-0 text-muted">{t('swap.tokenApproval')}</span>
                <span className="inline-flex min-w-0 items-center gap-1.5 text-right font-medium">
                  <span className="truncate">
                    {t('swap.approveAsset', { symbol: formatSymbol(approvalDetails.symbol) })}
                  </span>
                  <Icon
                    icon="lucide:chevron-down"
                    width={14}
                    className={cn(
                      'shrink-0 text-muted transition-transform',
                      showApprovalDetails && 'rotate-180'
                    )}
                  />
                </span>
              </button>
              {showApprovalDetails && (
                <div className="space-y-2 pb-3 pl-3 text-xs">
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('swap.approvalAmount')}</span>
                    <AmountDisplay
                      value={approvalDetails.amount}
                      symbol={formatSymbol(approvalDetails.symbol)}
                    />
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="shrink-0 text-muted">{t('swap.spender')}</span>
                    <span title={approvalDetails.spender} className="text-xs">
                      {formatSortAddress(approvalDetails.spender)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {keyUnavailable ? (
          <NearAccessKeyUnavailableNotice message={preparationError} className="mt-3" />
        ) : preparationError ? (
          <TransactionNotice
            message={
              reviewReason && reviewReason !== 'near-shortage'
                ? t(`swap.${reviewReason}`)
                : presentSigningTimeout(
                    presentNearBalanceShortage(preparationError, t) ?? preparationError,
                    t
                  )
            }
            tone={nearBalanceShortage ? 'warning' : 'error'}
            className="mt-3"
          />
        ) : !quoteExpired && insufficient ? (
          <TransactionNotice
            className="mt-3"
            tone="warning"
            message={insufficientMessage ?? insufficientBalanceLabel(t, insufficientSymbol)}
          />
        ) : !quoteExpired && feeNotice ? (
          <TransactionNotice className="mt-3" tone="warning" message={feeNotice} />
        ) : null}
      </div>

      <div className="page-footer">
        {actionStatus}
        {!quoteExpired && !quoteRefreshing && !preparationError && quoteChanges}
        <div className="flex gap-2.5">
          {onCancel && (
            <Button
              type="button"
              variant="secondary"
              size="wallet"
              onClick={onCancel}
              disabled={Boolean(isLoading) && !submissionTitle}
              className="min-w-0 flex-[1] bg-wallet-surface text-sm"
            >
              {t('common.cancel')}
            </Button>
          )}
          <Button
            type="button"
            size="wallet"
            onClick={primaryAction.onConfirm}
            disabled={isLoading || submitting || quoteRefreshing || primaryAction.confirmDisabled}
            isLoading={isLoading || submitting || quoteRefreshing}
            aria-label={
              primaryAction.onConfirm === onConfirm && approvalDetails && !combinedNetworkFee
                ? t('swap.confirmApproval')
                : primaryAction.confirmLabel
            }
            className={`min-w-0 flex-[2] text-sm text-black ${primaryAction.confirmTone === 'warning' ? 'bg-warning hover:bg-warning/90' : ''}`}
          >
            {primaryAction.confirmLabel}
          </Button>
        </div>
      </div>
    </>
  )
}

export function QuoteAssetRow({
  direction,
  token,
  amount,
  fiatValue,
  loading,
  catalogSymbols = false
}: {
  direction: 'pay' | 'receive'
  token: SwapToken
  amount: string
  fiatValue?: string
  loading?: boolean
  catalogSymbols?: boolean
}) {
  const { t } = useTranslation()
  return (
    <section className="flex min-w-0 items-start gap-4">
      <TokenIcon
        token={token}
        size={42}
        nativeReceipt={direction === 'receive' && !catalogSymbols}
      />
      <div className="min-w-0 flex-1">
        {loading && !amount ? (
          <div className="space-y-2 py-1" role="status" aria-label={t('swap.refreshingQuote')}>
            <div className="h-6 w-44 animate-pulse rounded bg-card" />
            <div className="h-3 w-16 animate-pulse rounded bg-card" />
          </div>
        ) : (
          <>
            <div
              className={
                amount.length > 13
                  ? 'min-w-0 text-lg font-semibold leading-8'
                  : 'min-w-0 text-[26px] font-semibold leading-8'
              }
            >
              <AmountDisplay
                value={amount}
                symbol={
                  direction === 'receive'
                    ? catalogSymbols
                      ? formatSymbol(token.symbol)
                      : formatSwapReceiveSymbol(token)
                    : formatSymbol(token.symbol)
                }
                prefix={direction === 'pay' ? '-' : '+'}
                className="max-w-full justify-start gap-1 font-sans tabular-nums"
              />
            </div>
            <p className="mt-0.5 text-sm text-muted">
              {fiatValue === undefined
                ? formatChainName(token.blockchain)
                : formatFiatAmount(fiatValue, { showSign: true })}
            </p>
          </>
        )}
      </div>
    </section>
  )
}

function SwapReviewParty({
  account,
  ...layout
}: Pick<React.ComponentProps<typeof TransactionReviewParty>, 'align' | 'chain' | 'fullAddress'> & {
  readonly account: SwapReviewAccount
}) {
  const { name, badge, address } = account
  const domain = badge === 'Public' ? 'public' : badge === 'Incognito' ? 'private' : undefined
  return (
    <TransactionReviewParty
      {...layout}
      accountName={name}
      domain={domain}
      badge={
        isFundingSource(badge) && address ? <ZcashFundingBadge address={address} /> : undefined
      }
      confidential={badge === 'Confidential'}
      address={address}
    />
  )
}

function DetailItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-3 border-b border-border/60 py-4 text-sm">
      <span className="shrink-0 text-muted">{label}</span>
      <div className="min-w-0 max-w-[65%] break-all text-right font-medium">{children}</div>
    </div>
  )
}
