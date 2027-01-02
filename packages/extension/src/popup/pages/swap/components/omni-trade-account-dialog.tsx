import { Icon } from '@iconify/react'
import { useState } from 'react'
import { ASSET_PRICE_SOURCE_ASSETS } from '@/config/asset-market-assets'
import type { OmniSetupFee, RheaSwapToken } from '@/services/swap/rhea'
import { getRheaSwapQuoteDeadline } from '@/core/transactions/rhea-swap-quote-validity'
import { findBuiltinEvmNetworkConfig, getSolanaNetworkConfig } from '@/config/networks'
import { useTranslation } from '@/i18n'
import { formatExplorerUrl } from '@/lib/block-explorer-preferences'
import { formatBaseUnitDecimalAmount as decimal, formatTokenQuantity } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import type { useOmniTrade } from '@/popup/hooks/useOmniTrade'
import { useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { getSwapQuoteNotice } from '@/services/swap/swap-quote-error-message'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { ReviewRows } from '@/popup/components/signing/SigningSummaryReview'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { TransactionProgressSteps } from '@/popup/components/transaction/TransactionProgressSteps'
import { TransactionReferenceValue } from '@/popup/components/transaction/TransactionReferenceValue'
import { ReviewDownTriangle } from '@/popup/components/transaction/TransactionReviewView'
import { Button } from '@/popup/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/popup/components/ui/dialog'
import { QuoteAssetRow } from '@/popup/pages/swap/components/swap-review-view'

type Props = NonNullable<ReturnType<typeof useOmniTrade>['dialog']> & {
  tokenIn: RheaSwapToken
  tokenOut: RheaSwapToken
  amountIn: string
  balancesHidden: boolean
}

function feeKey(fee: OmniSetupFee) {
  return `${fee.chainId}:${fee.token}`
}

export function OmniTradeAccountDialog({
  tokenIn,
  tokenOut,
  amountIn,
  balancesHidden,
  result,
  payment,
  busy,
  retryLabel,
  error,
  manual,
  onAction,
  onConfirm,
  onCancel
}: Props) {
  const { t } = useTranslation()
  const [paymentToken, setPaymentToken] = useState<string>()
  const fees = result?.kind === 'create' ? result.fees : []
  const selectedFee =
    fees.find(fee => feeKey(fee) === paymentToken && fee.amount) ?? fees.find(fee => fee.amount)
  const maxAmount = selectedFee?.amount
  const insufficient =
    selectedFee?.balance !== undefined &&
    maxAmount !== undefined &&
    BigInt(selectedFee.balance) < BigInt(maxAmount)
  const ready = result?.kind === 'ready' ? result : undefined
  const quote = ready?.quote
  const expired = useQuoteReviewTimer({
    active: Boolean(quote),
    expiresAt: quote ? getRheaSwapQuoteDeadline(quote) : null
  })
  const refresh = () => onAction({ kind: 'check' })
  const creating = result?.kind === 'creating'
  const pending = creating || result?.kind === 'upgrading'
  const order = result?.kind !== 'create' && result?.kind !== 'upgrade'
  const accountWaiting = (creating && !payment) || manual
  const refreshing = busy === 'check'
  const signing = busy === 'sign'
  const needsRetry = (manual || error || expired) && !signing
  const title =
    result?.kind === 'create'
      ? t('swap.omniCreate')
      : result?.kind === 'upgrade'
        ? t('swap.omniUpgrade')
        : t('swap.omniOrder')
  const paymentLink = payment && (
    <TransactionReferenceValue
      compact
      hash={payment.hash}
      url={formatExplorerUrl(payment.chainId, payment.hash, 'transaction', 'mainnet')}
    />
  )
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onCancel()
      }}
    >
      <DialogContent
        position="bottom"
        scroll="body"
        aria-describedby={undefined}
        showCloseButton={false}
        className={cn('gap-3 px-5 py-4', order && 'h-[min(480px,80dvh)]')}
      >
        <div className="flex min-h-8 shrink-0 items-center justify-between gap-2">
          <DialogTitle className="leading-tight">{title}</DialogTitle>
          {result && !pending && !expired && (
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={Boolean(busy)}
              isLoading={refreshing}
              aria-label={t('swap.omniRefresh')}
              title={t('swap.omniRefresh')}
              onClick={refresh}
            >
              {!refreshing && <Icon icon="lucide:refresh-cw" width={16} />}
            </Button>
          )}
        </div>
        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain">
          {selectedFee && (
            <fieldset disabled={Boolean(busy)} className="grid gap-2">
              <legend className="sr-only">{t('swap.omniPay')}</legend>
              {fees.map(fee => {
                const network = findBuiltinEvmNetworkConfig('mainnet', fee.chainId)
                const selected = fee === selectedFee
                return (
                  <label
                    key={feeKey(fee)}
                    className={cn(
                      'wallet-interactive flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border border-white/15 bg-card px-3 py-2 text-sm has-checked:border-primary has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-primary has-disabled:cursor-not-allowed',
                      !fee.amount && 'opacity-60'
                    )}
                  >
                    <TokenIcon
                      assetId={
                        fee.token === 'USDC'
                          ? ASSET_PRICE_SOURCE_ASSETS.usdc
                          : ASSET_PRICE_SOURCE_ASSETS.usdt
                      }
                      symbol={fee.token}
                      blockchain={network?.iconChain ?? 'sol'}
                      size={24}
                    />
                    <span className="shrink-0">
                      {fee.token}
                      <span className="block text-xs text-muted">
                        {network?.displayName ?? getSolanaNetworkConfig('mainnet').displayName}
                      </span>
                    </span>
                    <span className="ml-auto min-w-0 text-right tabular-nums">
                      {fee.amount ? (
                        <span title={decimal(fee.amount, fee.decimals)}>
                          <AmountDisplay value={decimal(fee.amount, fee.decimals)} profile="fee" />
                        </span>
                      ) : (
                        t('send.unavailable')
                      )}
                      {!balancesHidden && fee.balance !== undefined && (
                        <span className="block truncate text-xs text-muted">
                          {t('send.balance')}{' '}
                          {formatTokenQuantity(decimal(fee.balance, fee.decimals))}
                        </span>
                      )}
                    </span>
                    <input
                      type="radio"
                      name="omni-payment-token"
                      value={feeKey(fee)}
                      disabled={!fee.amount}
                      checked={selected}
                      onChange={() => setPaymentToken(feeKey(fee))}
                      className="size-4 shrink-0 cursor-[inherit] appearance-none rounded-full border border-white/30 bg-clip-content p-[3px] checked:border-primary checked:bg-primary"
                    />
                  </label>
                )
              })}
            </fieldset>
          )}
          {result?.kind === 'upgrade' && (
            <div className="flex justify-between gap-3 text-sm">
              <span className="shrink-0 text-muted">{t('swap.omniUpdateFee')}</span>
              <span className="break-all text-right tabular-nums">
                {decimal(result.amount, 24)} NEAR
              </span>
            </div>
          )}
          {order && (
            <div className="space-y-1 px-1">
              <QuoteAssetRow
                direction="pay"
                token={tokenIn}
                amount={decimal(quote?.amountIn ?? amountIn, tokenIn.decimals)}
              />
              <ReviewDownTriangle className="ml-4 text-muted/60" />
              <QuoteAssetRow
                direction="receive"
                token={tokenOut}
                amount={quote ? decimal(quote.estimatedOut, tokenOut.decimals) : ''}
                catalogSymbols
              />
            </div>
          )}
          {order && !pending && (payment || quote) && (
            <div className="flex items-center justify-between gap-2 text-xs" role="status">
              <span className="flex items-center gap-2 text-primary">
                <Icon icon="lucide:circle-check" width={16} />
                {quote ? t('swap.omniReady') : t('swap.omniPayment')}
              </span>
              {paymentLink}
            </div>
          )}
          {ready && (
            <div className="divide-y divide-border/60 rounded-2xl bg-card/70 px-4 py-1">
              <ReviewRows
                compact
                rows={[
                  {
                    label: t('swap.minimumReceive'),
                    value: `${decimal(ready.quote.minAmountOut, tokenOut.decimals)}\u00a0${tokenOut.symbol}`,
                    breakAll: true
                  },
                  {
                    label:
                      ready.sender === ready.quote.recipient
                        ? t('swap.omniSignerRecipient')
                        : t('send.recipient'),
                    value: ready.quote.recipient,
                    code: true,
                    breakAll: true
                  },
                  ...(ready.sender === ready.quote.recipient
                    ? []
                    : [
                        {
                          label: t('swap.omniSigner'),
                          value: ready.sender,
                          code: true,
                          breakAll: true
                        }
                      ]),
                  {
                    label: t('swap.omniAccount'),
                    value: ready.mcaAccountId,
                    code: true,
                    breakAll: true
                  }
                ]}
              />
            </div>
          )}
          {pending && (
            <TransactionProgressSteps
              hideHeading
              steps={[
                ...(creating
                  ? [
                      {
                        id: 'payment',
                        label: t('swap.omniPayment'),
                        state: payment ? ('complete' as const) : ('active' as const),
                        statusLabel: payment ? t('send.submittedStatus') : t('portfolio.processing')
                      }
                    ]
                  : []),
                {
                  id: 'account',
                  label: creating ? t('swap.omniCreating') : t('swap.omniUpgrading'),
                  state: error ? 'warning' : accountWaiting ? 'pending' : 'active',
                  statusLabel:
                    accountWaiting || error ? t('activity.pending') : t('portfolio.processing')
                },
                {
                  id: 'review',
                  label: t('swap.omniSign'),
                  state: 'pending',
                  statusLabel: t('activity.pending')
                }
              ]}
              referenceByStepId={paymentLink ? new Map([['payment', paymentLink]]) : undefined}
            />
          )}
          {(error || expired) && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error ? (getSwapQuoteNotice(error, t) ?? error) : t('swap.quoteExpired')}
            </p>
          )}
        </div>
        {insufficient && (
          <p role="alert" className="text-right text-xs text-destructive">
            {t('swap.insufficient')}
          </p>
        )}
        <DialogFooter className="mt-auto">
          <Button variant="secondary" onClick={onCancel}>
            {pending || busy || retryLabel ? t('common.close') : t('common.cancel')}
          </Button>
          {selectedFee && maxAmount && (
            <Button
              disabled={Boolean(busy) || insufficient}
              isLoading={busy === 'create'}
              className="px-2"
              onClick={() =>
                onAction({
                  kind: 'create',
                  chainId: selectedFee.chainId,
                  token: selectedFee.token,
                  maxAmount
                })
              }
            >
              {t('swap.omniPayToken', { token: selectedFee.token })}
            </Button>
          )}
          {result?.kind === 'upgrade' && (
            <Button
              disabled={Boolean(busy)}
              isLoading={busy === 'upgrade'}
              onClick={() => onAction({ kind: 'upgrade', maxAmount: result.amount })}
            >
              {t('swap.omniUpdate')}
            </Button>
          )}
          {order &&
            (needsRetry ? (
              <Button isLoading={refreshing} onClick={refresh}>
                {t('common.retry')}
              </Button>
            ) : !result || retryLabel ? (
              <Button isLoading className="px-1">
                {retryLabel ? `${t('common.retry')} ${retryLabel}` : t('common.loading')}
              </Button>
            ) : (
              <Button disabled={!quote || refreshing} isLoading={signing} onClick={onConfirm}>
                {t('swap.omniSign')}
              </Button>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
