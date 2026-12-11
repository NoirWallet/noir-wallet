import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { RouteProviderLabel } from '@/popup/components/transaction/RouteProviderLabel'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import {
  TransactionReviewExchangeSummary,
  TransactionReviewView
} from '@/popup/components/transaction/TransactionReviewView'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { classifyError } from '@/lib/errors'
import { formatShieldSymbol, formatSymbol } from '@/lib/format'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { quoteReviewPrimaryAction } from '@/popup/pages/swap/model/quote-review'
import { formatShieldQuoteTime } from '@/popup/pages/shield/model/transfer'
import {
  formatShieldSwapPreviewRate,
  shieldSwapPickerChain
} from '@/popup/pages/shield/model/swap-form'
import { ReviewValueSkeleton } from '../components/review-value-skeleton'
import { ShowMoreButton } from '../components/show-more-button'
import { SwapRateLine } from '../components/swap-rate-line'
import type { useShieldSwap } from '../hooks/use-shield-swap'

type ShieldSwapModel = ReturnType<typeof useShieldSwap>

export function ShieldSwapReviewView({ model }: { readonly model: ShieldSwapModel }) {
  const { activeAccount, busy, error, review } = model
  const prepared = review.prepared
  if (!prepared) return null
  const acceptLabel = review.reviewDescription.acceptLabel
  const needsNewQuote = !review.uncertain && review.reviewExpired
  const primaryAction = quoteReviewPrimaryAction({
    confirmLabel: review.uncertain ? 'Check status' : 'Confirm',
    onConfirm: () => void review.confirm(),
    confirmDisabled:
      !review.uncertain &&
      (Boolean(error) ||
        needsNewQuote ||
        (!review.reviewAccepted && !acceptLabel) ||
        !review.reviewMatchesDraft),
    refresh:
      !review.uncertain && review.reviewMatchesDraft && (needsNewQuote || error)
        ? {
            onClick: () => void review.refreshReview(),
            retry: Boolean(error && !review.reviewExpired)
          }
        : undefined,
    accept:
      !review.uncertain && review.reviewMatchesDraft && !error && !needsNewQuote && acceptLabel
        ? { label: acceptLabel, onClick: review.acceptReview }
        : undefined
  })
  const output = formatBaseUnitDecimalAmount(
    prepared.review.expectedOutputRaw,
    prepared.to.asset.metadata.decimals
  )
  const minimum = formatBaseUnitAmount(
    prepared.review.minimumOutputRaw,
    prepared.to.asset.metadata.decimals
  )
  const feeAmount =
    !prepared.review.quoteWithdrawFeeRaw || prepared.review.quoteWithdrawFeeRaw === '0'
      ? null
      : formatBaseUnitDecimalAmount(
          prepared.review.quoteWithdrawFeeRaw,
          prepared.to.asset.metadata.decimals
        )
  const appFeeBps = prepared.review.quoteAppFeeBps ?? 0
  const currentRate = formatShieldSwapPreviewRate(
    prepared.amount,
    prepared.review.expectedOutputRaw,
    prepared.to.asset.metadata.decimals
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TransactionReviewView
        variant="figma"
        title="Confirm Swap"
        asset={{
          assetId: prepared.from.asset.asset.id,
          symbol: formatShieldSymbol(prepared.from.asset.metadata.symbol),
          icon: prepared.from.asset.metadata.iconUrl
        }}
        amount={prepared.amount}
        amountPrefix="−"
        network=""
        submissionDestination={{
          label: 'Expected receive',
          content: (
            <AmountDisplay
              value={output}
              symbol={formatShieldSymbol(prepared.to.asset.metadata.symbol)}
            />
          )
        }}
        summary={
          <TransactionReviewExchangeSummary
            presentation="exchange"
            source={{
              asset: {
                assetId: prepared.from.asset.asset.id,
                symbol: formatShieldSymbol(prepared.from.asset.metadata.symbol),
                icon: prepared.from.asset.metadata.iconUrl,
                blockchain: shieldSwapPickerChain(prepared.from).badgeBlockchain
              },
              amount: prepared.amount
            }}
            destination={{
              asset: {
                assetId: prepared.to.asset.asset.id,
                symbol: formatShieldSymbol(prepared.to.asset.metadata.symbol),
                icon: prepared.to.asset.metadata.iconUrl,
                blockchain: shieldSwapPickerChain(prepared.to).badgeBlockchain
              },
              amount: output
            }}
            destinationLoading={review.refreshingReview}
          />
        }
        rows={[
          {
            label: 'Provider',
            content: <RouteProviderLabel router="near-confidential" />
          },
          ...(prepared.request.externalRecipient
            ? [
                {
                  label: 'Recipient',
                  content: (
                    <TransactionReviewParty
                      address={prepared.request.externalRecipient}
                      chain={{ name: 'Zcash', icon: 'zcash' }}
                      badge={
                        <ZcashFundingBadge
                          source={
                            prepared.request.externalRecipient.startsWith('t')
                              ? 'transparent'
                              : 'shielded'
                          }
                        />
                      }
                    />
                  )
                }
              ]
            : []),
          {
            label: 'Rate',
            content: (
              <SwapRateLine
                presentation="review"
                baseSymbol={formatShieldSymbol(prepared.from.asset.metadata.symbol)}
                quoteSymbol={formatShieldSymbol(prepared.to.asset.metadata.symbol)}
                rate={currentRate}
              />
            )
          },
          {
            label: 'Minimum receive',
            content: review.refreshingReview ? (
              <ReviewValueSkeleton className="w-24" />
            ) : (
              <AmountDisplay
                value={minimum}
                symbol={formatShieldSymbol(prepared.to.asset.metadata.symbol)}
              />
            )
          },
          ...(review.showReviewMore
            ? [
                ...(appFeeBps > 0 || feeAmount !== null
                  ? [
                      {
                        label: 'Fee',
                        content: (
                          <>
                            {appFeeBps > 0 && (
                              <QuoteFeeAmount
                                sourceAmountRaw={prepared.review.sourceAmountRaw}
                                decimals={prepared.from.asset.metadata.decimals}
                                symbol={prepared.from.asset.metadata.symbol}
                                bps={appFeeBps}
                              />
                            )}
                            {appFeeBps > 0 && feeAmount !== null && ' + '}
                            {feeAmount !== null && (
                              <AmountDisplay
                                value={feeAmount}
                                symbol={formatSymbol(prepared.to.asset.metadata.symbol)}
                                profile="fee"
                              />
                            )}
                          </>
                        )
                      }
                    ]
                  : []),
                {
                  label: 'Slippage',
                  content: `${(prepared.request.slippageBps / 100).toString()}%`
                },
                {
                  label: 'Used account',
                  content: activeAccount?.accountDisplayName ?? '—'
                },
                ...(prepared.review.quoteTimeEstimateSeconds === undefined
                  ? []
                  : [
                      {
                        label: 'Estimated time',
                        content: formatShieldQuoteTime(prepared.review.quoteTimeEstimateSeconds)
                      }
                    ])
              ]
            : [])
        ]}
        quoteChanges={
          !review.refreshingReview && !needsNewQuote && !error && !review.uncertain ? (
            <QuoteReviewChanges
              changes={review.reviewDescription.changes}
              output={{
                decimals: prepared.to.asset.metadata.decimals,
                symbol: formatShieldSymbol(prepared.to.asset.metadata.symbol)
              }}
            />
          ) : undefined
        }
        afterRows={
          <div className="pt-3">
            <div className="flex items-center justify-between gap-3">
              <ShowMoreButton
                expanded={review.showReviewMore}
                onToggle={() => review.setShowReviewMore(value => !value)}
              />
            </div>
          </div>
        }
        error={
          error || (needsNewQuote && !review.refreshingReview) ? (
            <TransactionNotice
              className="mt-3"
              message={error ? classifyError(error).userMessage : 'Quote expired.'}
              tone={error ? 'error' : 'muted'}
            />
          ) : undefined
        }
        {...primaryAction}
        confirming={busy}
        submitting={
          busy &&
          !review.refreshingReview &&
          review.confirmationAttempt.current === prepared.review.planId
        }
        preparing={review.refreshingReview}
        onCancel={() => void review.cancelReview()}
      />
    </div>
  )
}
