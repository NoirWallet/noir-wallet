import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import type { RheaSwapReviewView, RheaSwapToken } from '@/services/swap/rhea'
import type { RheaSwapProviderView } from '@/core/swap/rhea-quote-view'
import { formatChainName, formatSortAddress, formatSymbol } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import {
  presentNearBalanceShortage,
  readNearBalanceShortage
} from '@/services/swap/swap-quote-error-message'
import { localizedQuoteAction, insufficientBalanceLabel } from '@/popup/components/swap/swap-copy'
import { isSwapAwaitingBroadcastMessage } from '@/services/swap/rhea/rhea-swap-client'
import type { GasStationSubmissionAmount } from '@/popup/pages/gas-station/gas-panel/submission'
import { QuoteFeeAmount } from './QuoteFeeAmount'
import { RouteProviderLabel } from './RouteProviderLabel'
import { TransactionReviewView } from './TransactionReviewView'
import { TransactionReviewParty } from './TransactionReviewParty'

export function CrossChainSendReviewView({
  source,
  destination,
  sourceNetwork = formatChainName(source.blockchain),
  sourceAddress,
  sourceAccountName,
  sourceDomain,
  review,
  routeCost,
  sourceNetworkFee,
  combinedNetworkFee,
  sourceFeeControl,
  executionTarget,
  approval,
  isPreparingReview,
  isSending,
  submitting,
  submissionTitle,
  submissionDescription,
  submissionAmount,
  cancelDisabled,
  reviewedQuoteReady,
  quoteExpired,
  quoteAcceptanceLabel,
  quoteChanges,
  transferPreparationError,
  insufficientFunds,
  insufficientSymbol = source.symbol,
  feeBlocked = false,
  feeNotice,
  onRefresh,
  onAccept,
  onRetryPreparation,
  onCancel,
  onConfirm
}: {
  readonly source: RheaSwapToken
  readonly destination: RheaSwapToken
  readonly sourceNetwork?: string
  readonly sourceAddress?: string
  readonly sourceAccountName?: string
  readonly sourceDomain?: 'public' | 'private'
  readonly review: RheaSwapProviderView &
    Pick<RheaSwapReviewView, 'amountIn' | 'estimatedOut' | 'recipient' | 'appFeeBps'>
  readonly routeCost: string | null
  readonly sourceNetworkFee: { readonly amount: string; readonly symbol: string } | null
  readonly combinedNetworkFee?: { readonly amount: string; readonly symbol: string }
  readonly sourceFeeControl?: ReactNode
  readonly executionTarget: { readonly label: string; readonly address: string } | null
  readonly approval?: { readonly amountRaw: string; readonly spender: string }
  readonly isPreparingReview: boolean
  readonly isSending: boolean
  readonly submitting?: boolean
  readonly submissionTitle?: string
  readonly submissionDescription?: string
  readonly submissionAmount?: GasStationSubmissionAmount
  readonly cancelDisabled?: boolean
  readonly reviewedQuoteReady: boolean
  readonly quoteExpired: boolean
  readonly quoteAcceptanceLabel?: string
  readonly quoteChanges?: ReactNode
  readonly transferPreparationError: string | null
  readonly insufficientFunds: boolean
  readonly insufficientSymbol?: string
  /** Fee payer is still loading or cannot cover the network fee. */
  readonly feeBlocked?: boolean
  /** Balance notice for the selected fee payer (native token or Gas Station). */
  readonly feeNotice?: string | null
  readonly onRefresh: () => void
  readonly onAccept: () => void
  readonly onRetryPreparation: () => void
  readonly onCancel: () => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation()
  const nearBalanceShortage = transferPreparationError
    ? readNearBalanceShortage(transferPreparationError)
    : null
  const awaitingBroadcast = Boolean(
    transferPreparationError && isSwapAwaitingBroadcastMessage(transferPreparationError)
  )
  const primaryAction = localizedQuoteAction(t, {
    confirmLabel: combinedNetworkFee
      ? t('send.approveAndSend')
      : approval
        ? t('swap.approveToken')
        : t('send.confirmSend'),
    onConfirm,
    confirmDisabled:
      !reviewedQuoteReady || Boolean(transferPreparationError) || insufficientFunds || feeBlocked,
    refresh: awaitingBroadcast
      ? undefined
      : transferPreparationError && !nearBalanceShortage
        ? { onClick: onRetryPreparation, retry: true }
        : !reviewedQuoteReady && !nearBalanceShortage
          ? { onClick: onRefresh }
          : undefined,
    accept: quoteAcceptanceLabel ? { label: quoteAcceptanceLabel, onClick: onAccept } : undefined
  })
  return (
    <TransactionReviewView
      title={approval && !combinedNetworkFee ? t('swap.tokenApproval') : t('send.confirmSend')}
      variant="figma"
      asset={{
        assetId: source.assetId,
        symbol: formatSymbol(source.symbol),
        icon: source.icon ?? undefined,
        blockchain: source.blockchain
      }}
      amount={formatBaseUnitDecimalAmount(review.amountIn, source.decimals)}
      network={sourceNetwork}
      rows={[
        {
          label: t('send.from'),
          showDuringSubmission: true,
          content: (
            <TransactionReviewParty
              accountName={sourceAccountName}
              domain={sourceDomain}
              address={sourceAddress}
              chain={{ name: sourceNetwork, icon: source.blockchain }}
            />
          )
        },
        {
          label: t('send.recipient'),
          showDuringSubmission: true,
          content: (
            <TransactionReviewParty
              address={review.recipient}
              chain={{
                name: formatChainName(destination.blockchain),
                icon: destination.blockchain
              }}
            />
          )
        },
        {
          label: t('send.estimatedReceive'),
          content: isPreparingReview ? (
            t('swap.updating')
          ) : reviewedQuoteReady ? (
            <AmountDisplay
              value={formatBaseUnitDecimalAmount(review.estimatedOut, destination.decimals)}
              symbol={formatSwapReceiveSymbol(destination)}
            />
          ) : (
            t('portfolio.unavailable')
          )
        },
        {
          label: t('send.fee'),
          content: isPreparingReview ? (
            t('swap.updating')
          ) : reviewedQuoteReady && review.appFeeBps ? (
            <QuoteFeeAmount
              sourceAmountRaw={review.amountIn}
              decimals={source.decimals}
              symbol={source.symbol}
              bps={review.appFeeBps}
              fallbackAmount={routeCost}
            />
          ) : routeCost === null ? (
            t('portfolio.unavailable')
          ) : (
            <AmountDisplay value={routeCost} symbol={formatSymbol(source.symbol)} profile="fee" />
          )
        },
        ...(combinedNetworkFee
          ? [
              {
                label: t('send.networkFee'),
                content: (
                  <AmountDisplay
                    value={combinedNetworkFee.amount}
                    symbol={combinedNetworkFee.symbol}
                    profile="fee"
                  />
                )
              }
            ]
          : []),
        ...(sourceNetworkFee
          ? [
              {
                label: t(combinedNetworkFee ? 'swap.approvalFee' : 'send.networkFee'),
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
        ...(executionTarget
          ? [
              {
                label: executionTarget.label,
                content: (
                  <span className="font-mono" title={executionTarget.address}>
                    {formatSortAddress(executionTarget.address)}
                  </span>
                )
              }
            ]
          : []),
        ...(approval
          ? [
              {
                label: t('swap.approvalAmount'),
                content: (
                  <AmountDisplay
                    value={formatBaseUnitDecimalAmount(approval.amountRaw, source.decimals)}
                    symbol={formatSymbol(source.symbol)}
                  />
                )
              },
              {
                label: t('swap.spender'),
                content: (
                  <span className="font-mono" title={approval.spender}>
                    {formatSortAddress(approval.spender)}
                  </span>
                )
              }
            ]
          : []),
        {
          label: t('send.provider'),
          content: <RouteProviderLabel provider={review} />
        }
      ]}
      quoteChanges={reviewedQuoteReady ? quoteChanges : undefined}
      error={
        transferPreparationError ? (
          <TransactionNotice
            message={presentNearBalanceShortage(transferPreparationError, t)}
            tone={nearBalanceShortage ? 'warning' : 'error'}
          />
        ) : !isPreparingReview && !reviewedQuoteReady ? (
          <TransactionNotice
            message={t(quoteExpired ? 'swap.quoteExpired' : 'swap.quoteUnavailable')}
            tone={quoteExpired ? 'muted' : 'error'}
          />
        ) : insufficientFunds ? (
          <TransactionNotice message={insufficientBalanceLabel(t, insufficientSymbol)} />
        ) : feeNotice ? (
          <TransactionNotice tone="warning" message={feeNotice} />
        ) : undefined
      }
      {...primaryAction}
      confirming={isSending}
      preparing={isPreparingReview}
      submitting={submitting ?? isSending}
      submissionTitle={submissionTitle}
      submissionDescription={submissionDescription}
      submissionAmount={submissionAmount}
      cancelDisabled={cancelDisabled}
      onCancel={onCancel}
    />
  )
}
