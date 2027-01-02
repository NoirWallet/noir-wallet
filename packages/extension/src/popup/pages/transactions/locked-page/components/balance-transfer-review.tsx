import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { formatSymbol } from '@/lib/format'
import { isNearAccessKeyUnavailableMessage } from '@/lib/near-access-key-unavailable'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { insufficientBalanceLabel, localizedQuoteAction } from '@/popup/components/swap/swap-copy'
import { NearAccessKeyUnavailableNotice } from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import {
  TransactionReviewView,
  type TransactionReviewRow
} from '@/popup/components/transaction/TransactionReviewView'
import { getCrossChainSendRouteCost } from '@/services/send/cross-chain-send-assets'
import { isSwapAwaitingBroadcastMessage } from '@/services/swap/rhea/rhea-swap-client'
import {
  presentNearBalanceShortage,
  readNearBalanceShortage
} from '@/services/swap/swap-quote-error-message'
import type { useLockedQuoteFlow } from '../hooks/use-locked-quote-flow'

export function BalanceTransferReview({
  flow,
  title,
  accountName,
  networkFee,
  feeControl,
  onCancel
}: {
  readonly flow: ReturnType<typeof useLockedQuoteFlow>
  readonly title: string
  readonly accountName?: string
  readonly networkFee?: { readonly amount: string; readonly symbol: string } | null
  readonly feeControl?: ReactNode
  readonly onCancel: () => void
}) {
  const { t } = useTranslation()
  const { state, walletOwnedSource: source, quoteAcceptanceLabel } = flow
  const feeState = flow.managedFee ? flow.feeState : null
  const { review, tokenIn, tokenOut, pendingApproval, sending, preparing } = state
  if (!source || !review || !tokenIn || !tokenOut) return null

  const chain = source.chain.chain
  const symbol = formatSymbol(tokenIn.symbol)
  const rows: TransactionReviewRow[] = [
    {
      label: t('swap.from'),
      showDuringSubmission: true,
      content: (
        <TransactionReviewParty
          accountName={accountName}
          domain={flow.sourceMode === 'private' ? 'private' : 'public'}
          address={source.refundAddress}
          chain={chain}
        />
      )
    },
    {
      label: t('swap.to'),
      showDuringSubmission: true,
      content: (
        <TransactionReviewParty
          accountName={accountName}
          domain={flow.destinationMode === 'private' ? 'private' : 'public'}
          address={review.recipient}
          chain={flow.destinationTarget?.chain ?? chain}
        />
      )
    },
    {
      label: t('send.youReceive'),
      content: (
        <AmountDisplay
          value={formatBaseUnitDecimalAmount(review.estimatedOut, tokenOut.decimals)}
          symbol={formatSymbol(tokenOut.symbol)}
        />
      )
    }
  ]
  if (review.appFeeBps) {
    rows.push({
      label: t('send.fee'),
      content: (
        <QuoteFeeAmount
          sourceAmountRaw={review.amountIn}
          decimals={tokenIn.decimals}
          symbol={symbol}
          bps={review.appFeeBps}
          fallbackAmount={getCrossChainSendRouteCost({
            source: tokenIn,
            destination: tokenOut,
            amountInRaw: review.amountIn,
            estimatedOutRaw: review.estimatedOut
          })}
        />
      )
    })
  }
  if (networkFee) {
    rows.push({
      label: t('send.networkFee'),
      content: feeControl ?? (
        <AmountDisplay value={networkFee.amount} symbol={networkFee.symbol} profile="fee" />
      )
    })
  }
  if (pendingApproval) {
    rows.push({
      label: t('swap.spender'),
      content: <TransactionReviewParty address={pendingApproval.approval.spender} fullAddress />
    })
    rows.push({
      label: t('swap.approvalAmount'),
      content: (
        <AmountDisplay
          value={formatBaseUnitDecimalAmount(pendingApproval.approval.amountRaw, tokenIn.decimals)}
          symbol={symbol}
        />
      )
    })
  }
  const insufficient = state.insufficient || flow.preparedFeeUnaffordable
  const failure = flow.stationUnavailable
    ? t('gasStation.unavailableOnChain')
    : state.preparationError
  const shortage = failure && readNearBalanceShortage(failure)
  const retryable =
    failure && !flow.stationUnavailable && !shortage && !isSwapAwaitingBroadcastMessage(failure)
  const unavailable = !flow.reviewMatchesRequest || !(state.signingReview || state.preparedTransfer)
  const message =
    presentNearBalanceShortage(failure, t) ??
    (flow.quoteExpired
      ? t('swap.quoteExpired')
      : unavailable
        ? t('swap.unavailableReview')
        : insufficient
          ? insufficientBalanceLabel(t, flow.reviewBalanceSymbol)
          : feeState?.notice)
  const submission = flow.feeState?.submission

  return (
    <div className="page-container">
      <TransactionReviewView
        title={title}
        variant="figma"
        asset={{
          assetId: tokenIn.assetId,
          symbol,
          icon: tokenIn.icon ?? tokenIn.coingeckoIcon ?? undefined,
          blockchain: tokenIn.blockchain,
          nativeChain: tokenIn.contractAddress == null ? tokenIn.blockchain : undefined
        }}
        amount={formatBaseUnitDecimalAmount(review.amountIn, tokenIn.decimals)}
        network={chain.displayName}
        rows={rows}
        quoteChanges={<QuoteReviewChanges changes={flow.quoteChanges} output={tokenOut} />}
        error={
          !preparing &&
          message &&
          (isNearAccessKeyUnavailableMessage(message) ? (
            <NearAccessKeyUnavailableNotice message={message} className="mt-3" />
          ) : (
            <TransactionNotice
              message={message}
              tone={shortage || !failure ? 'warning' : 'error'}
              className="mt-3"
            />
          ))
        }
        {...localizedQuoteAction(t, {
          confirmLabel: pendingApproval ? t('swap.confirmApproval') : title,
          onConfirm: flow.confirm,
          confirmDisabled:
            unavailable ||
            insufficient ||
            (flow.managedFee && (!feeState || feeState.blocked)) ||
            Boolean(failure) ||
            (!flow.quoteAccepted && !quoteAcceptanceLabel),
          refresh:
            retryable || (!failure && flow.quoteExpired)
              ? { onClick: () => void flow.review(), retry: Boolean(retryable) }
              : undefined,
          accept: quoteAcceptanceLabel
            ? { label: quoteAcceptanceLabel, onClick: flow.acceptQuote }
            : undefined
        })}
        confirming={sending || preparing}
        submitting={sending}
        submissionTitle={submission?.submissionTitle}
        submissionDescription={submission?.submissionDescription}
        onCancel={onCancel}
      />
    </div>
  )
}
