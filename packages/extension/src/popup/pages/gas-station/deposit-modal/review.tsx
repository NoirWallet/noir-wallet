import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import type { QuoteResult } from '@/services/clients/near-intents/one-click/intents-api'
import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { Button } from '@/popup/components/ui/button'
import { getPreparedSwapNetworkFee } from '@/services/swap/swap-page-model'
import type { PreparedQuoteDepositTransfer } from '@/services/swap/quote-deposit-transfer-client'
import { GasStationReviewRow } from '../components/review-row'

type DepositTransfer = Extract<PreparedQuoteDepositTransfer, { family: 'evm' | 'near' | 'solana' }>
type DepositQuote = NonNullable<NonNullable<QuoteResult['quoteSuccessResult']>['quote']>

export interface GasStationDepositReviewProps {
  /** The quote and transfer must have been prepared for this exact deposit request. */
  prepared: DepositTransfer
  quote: DepositQuote
  /** Service-bound NEAR USDC account credited after the swap. */
  recipient: string
  onConfirm: () => void
  onCancel: () => void
  busy?: boolean
  error?: string | null
}

export function GasStationDepositReview({
  prepared,
  quote,
  recipient,
  onConfirm,
  onCancel,
  busy = false,
  error
}: GasStationDepositReviewProps) {
  const { t } = useTranslation()
  const [now, setNow] = useState(Date.now())
  const intent = prepared.review.graph.root.intent
  const binding = intent?.protocol
  const source = prepared.source.asset.metadata
  const fee = getPreparedSwapNetworkFee(prepared)
  const deadline = Date.parse(quote.deadline)
  const expiresAt = Math.min(
    deadline,
    prepared.review.review.expiresAt,
    binding?.provider === 'near-intents' ? binding.expiresAt : Infinity
  )

  useEffect(() => {
    setNow(Date.now())
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return
    const timer = window.setTimeout(() => setNow(Date.now()), expiresAt - Date.now() + 1)
    return () => window.clearTimeout(timer)
  }, [expiresAt])

  const amountRaw = intent?.primaryAmount?.amountRaw
  const destination = intent?.recipient?.address
  const quoteAmountsValid =
    /^\d+$/.test(quote.amountOut) &&
    /^\d+$/.test(quote.minAmountOut) &&
    BigInt(quote.minAmountOut) <= BigInt(quote.amountOut)
  const valid =
    !!amountRaw &&
    amountRaw === quote.amountIn &&
    intent?.primaryAmount?.assetId === prepared.source.asset.asset.id &&
    intent?.recipient?.chainId === prepared.source.chain.chain.id &&
    !!destination &&
    destination === quote.depositAddress &&
    binding?.provider === 'near-intents' &&
    binding.kind === 'swap' &&
    binding.depositAddress === quote.depositAddress &&
    binding.origin.assetId === prepared.source.asset.asset.id &&
    binding.refundAddress === prepared.source.refundAddress &&
    binding.destination.recipient === recipient &&
    binding.destination.expectedAmountRaw === quote.amountOut &&
    binding.destination.minimumAmountRaw === quote.minAmountOut &&
    !!recipient &&
    !!fee &&
    intent?.feeLimit?.assetId === prepared.source.networkFeeAsset.asset.id &&
    Number.isFinite(expiresAt) &&
    expiresAt > now &&
    quoteAmountsValid
  const sourceAmount = amountRaw ? formatBaseUnitDecimalAmount(amountRaw, source.decimals) : '—'
  // The deposit route resolves specifically to NEAR USDC (six decimal places).
  const expected = /^\d+$/.test(quote.amountOut)
    ? formatBaseUnitDecimalAmount(quote.amountOut, 6)
    : '—'
  const minimum = /^\d+$/.test(quote.minAmountOut)
    ? formatBaseUnitDecimalAmount(quote.minAmountOut, 6)
    : '—'

  return (
    <section aria-label={t('gasStation.reviewDeposit')} className="mt-[18px]">
      <dl>
        <GasStationReviewRow label={t('common.send')} value={`${sourceAmount} ${source.symbol}`} />
        <GasStationReviewRow
          label={prepared.family === 'evm' ? t('send.maxNetworkFee') : t('send.networkFee')}
          value={fee ? `${fee.amount} ${fee.symbol}` : '—'}
        />
        <GasStationReviewRow
          label={t('gasStation.depositAddress')}
          value={destination ? formatSortAddress(destination) : '—'}
        />
        <GasStationReviewRow label={t('gasStation.expected')} value={`${expected} USDC`} />
        <GasStationReviewRow label={t('gasStation.minimum')} value={`${minimum} USDC`} />
      </dl>
      {!valid && (
        <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
          {t('gasStation.quoteInvalid')}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
          {error}
        </p>
      )}
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2.5">
        <Button
          type="button"
          variant="outline"
          size="wallet"
          className="border-white/10 bg-card"
          disabled={busy}
          onClick={onCancel}
        >
          {t('common.cancel')}
        </Button>
        <Button
          type="button"
          size="wallet"
          disabled={busy || !valid}
          isLoading={busy}
          onClick={onConfirm}
        >
          {busy ? t('gasStation.submitting') : t('common.confirm')}
        </Button>
      </div>
    </section>
  )
}
