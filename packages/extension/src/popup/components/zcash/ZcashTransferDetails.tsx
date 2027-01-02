import { useTranslation } from '@/i18n'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import {
  TransactionNotice,
  type TransactionNoticeContent
} from '@/popup/components/transaction/TransactionNotice'
import { ZcashSyncProgress } from '@/popup/components/zcash/ZcashSyncProgress'
import { SendRouteInfoCard } from '@/popup/components/transaction/SendInputCards'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import { ZcashFundingBadge } from './ZcashFundingBadge'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import {
  TransactionReviewDialog,
  TransactionReviewView
} from '@/popup/components/transaction/TransactionReviewView'
import { NearConfidentialProviderLabel } from '@/popup/components/transaction/NearConfidentialFeeChoice'
import zcashShieldLogo from '@/images/figma-zcash-shield.svg'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { ZEC_DECIMALS } from '@/config/wallet'
import { Skeleton } from '@/popup/components/ui/skeleton'

import type { ZcashTransferState } from '@/popup/hooks/useZcashTransfer'

function FixedNetworkFee({
  amount,
  loading
}: Readonly<{ amount: string | null; loading: boolean }>) {
  const { t } = useTranslation()
  if (loading) {
    return (
      <span role="status" aria-label={t('send.estimateFee')}>
        <Skeleton className="h-4 w-24" />
      </span>
    )
  }
  return amount === null ? '—' : <AmountDisplay value={amount} symbol="ZEC" profile="fee" />
}

export function ZcashTransferRoute({
  route,
  networkFeeNotice
}: {
  readonly route: ZcashTransferState['route']
  readonly networkFeeNotice?: TransactionNoticeContent | null
}) {
  return (
    <SendRouteInfoCard
      provider={
        route.confidential ? (
          <NearConfidentialProviderLabel />
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <img src={zcashShieldLogo} alt="" className="size-5 rounded" />
            Zcash
          </span>
        )
      }
      networkFee={
        route.fixedFee ? (
          <FixedNetworkFee {...route.fixedFee} />
        ) : route.feeControl ? (
          <NetworkFeeTierPicker chainFamily="zcash" {...route.feeControl} hideLabel />
        ) : undefined
      }
      networkFeeNotice={networkFeeNotice}
      fee={
        route.appFee ? (
          <QuoteFeeAmount
            {...route.appFee}
            decimals={ZEC_DECIMALS}
            symbol="ZEC"
            fallbackAmount={route.routeCost}
          />
        ) : route.confidential && !route.feeControl ? (
          <AmountDisplay value={route.routeCost} symbol="ZEC" profile="fee" />
        ) : undefined
      }
      time={route.time}
      estimatedReceive={route.estimatedReceive}
    />
  )
}

export function ZcashTransferSyncStatus({
  progress
}: {
  readonly progress: ZcashTransferState['sync']['progress']
}) {
  return progress ? <ZcashSyncProgress className="mb-2 w-fit" showLabel {...progress} /> : null
}

export function ZcashTransferReview({ transfer }: { readonly transfer: ZcashTransferState }) {
  const { t } = useTranslation()
  const { review, networkName, action } = transfer
  const { quote } = review
  const chain = { name: networkName, icon: 'zcash' }
  const title = t(`send.confirm${action.label}`)
  return (
    <TransactionReviewDialog
      open={review.open}
      title={title}
      description={t('send.reviewDescription')}
      fullHeight={review.submitting}
      onOpenChange={review.onOpenChange}
    >
      <TransactionReviewView
        title={title}
        showTitle
        variant="figma"
        asset={{ symbol: 'ZEC', nativeChain: 'zcash' }}
        amount={review.amount}
        amountPrefix={review.amountPrefix}
        fiatValue={review.fiatValue}
        network={networkName}
        rows={[
          {
            label: t(review.selfTransfer ? 'swap.from' : 'send.sendFrom'),
            showDuringSubmission: true,
            content: (
              <TransactionReviewParty
                accountName={review.from.accountDisplayName}
                badge={<ZcashFundingBadge address={review.from.address} />}
                address={review.from.address}
                chain={chain}
              />
            )
          },
          {
            label: t(review.selfTransfer ? 'swap.to' : 'send.recipient'),
            showDuringSubmission: true,
            content: (
              <TransactionReviewParty
                accountName={review.confidential ? undefined : review.to.name}
                domain={review.confidential ? 'shield' : undefined}
                badge={
                  review.confidential ? undefined : (
                    <ZcashFundingBadge address={review.to.address} />
                  )
                }
                confidential={review.confidential}
                address={review.confidential ? undefined : review.to.address}
                chain={chain}
              />
            )
          },
          ...(review.confidential && quote
            ? [
                {
                  label: t('send.youReceive'),
                  content: (
                    <AmountDisplay
                      value={formatBaseUnitDecimalAmount(quote.expectedOutputRaw, ZEC_DECIMALS)}
                      symbol="ZEC"
                    />
                  )
                },
                {
                  label: t('swap.minimumReceive'),
                  content: (
                    <AmountDisplay
                      value={formatBaseUnitDecimalAmount(quote.minimumOutputRaw, ZEC_DECIMALS)}
                      symbol="ZEC"
                    />
                  )
                },
                {
                  label: t('swap.refundAddress'),
                  content: <TransactionReviewParty address={quote.refundAddress} chain={chain} />
                }
              ]
            : []),
          ...(review.memo ? [{ label: t('activity.memo'), content: review.memo }] : []),
          ...(review.confidential && quote?.appFeeBps
            ? [
                {
                  label: t('send.fee'),
                  content: (
                    <QuoteFeeAmount
                      sourceAmountRaw={quote.amountZats}
                      decimals={ZEC_DECIMALS}
                      symbol="ZEC"
                      bps={quote.appFeeBps}
                    />
                  )
                }
              ]
            : []),
          {
            label: t('send.networkFee'),
            content: review.fixedFee ? (
              <FixedNetworkFee {...review.fixedFee} />
            ) : (
              <NetworkFeeTierPicker chainFamily="zcash" {...review.feeControl} hideLabel />
            )
          }
        ]}
        quoteChanges={
          quote && (
            <QuoteReviewChanges
              changes={review.changes}
              output={{ decimals: quote.destinationDecimals, symbol: quote.destinationSymbol }}
            />
          )
        }
        actionNotice={
          <>
            {review.publicRecipient && (
              <TransactionNotice
                className="mb-2"
                tone="warning"
                message={t('send.publicRecipient')}
              />
            )}
            {review.error && <TransactionNotice className="mb-2" {...review.error} />}
          </>
        }
        confirmLabel={review.confirmLabel}
        confirmTone={review.confirmTone}
        preparing={review.preparing}
        confirming={review.confirming}
        submitting={review.submitting}
        confirmDisabled={review.confirmDisabled}
        cancelDisabled={review.cancelDisabled}
        onCancel={review.onCancel}
        onConfirm={review.onConfirm}
      />
    </TransactionReviewDialog>
  )
}
