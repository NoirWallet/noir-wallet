import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import type { QuoteResult } from '@/core/services/intents-api'
import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { Button } from '@/popup/components/ui/button'
import { getPreparedSwapNetworkFee } from '@/popup/services/swap-page-model'
import type { PreparedDepositSend } from './send'
import { GasStationReviewRow } from '../components/review-row'

type DepositQuote = NonNullable<NonNullable<QuoteResult['quoteSuccessResult']>['quote']>

export interface GasStationDepositReviewProps {
  /** The quote and transfer must have been prepared for this exact deposit request. */
  prepared: PreparedDepositSend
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
  const zcash = prepared.family === 'zcash' ? prepared : null
  const transfer = prepared.family === 'zcash' ? null : prepared.prepared
  const intent = transfer?.review.graph.root.intent
  const binding = intent?.protocol
  const source = zcash?.source.asset.metadata ?? transfer?.source.asset.metadata
  const fee = transfer ? getPreparedSwapNetworkFee(transfer) : null
  const deadline = Date.parse(quote.deadline)
  const expiresAt = zcash
    ? deadline
    : Math.min(
        deadline,
        transfer?.review.review.expiresAt ?? 0,
        binding?.provider === 'near-intents' ? binding.expiresAt : Infinity
      )

  useEffect(() => {
    setNow(Date.now())
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return
    const timer = window.setTimeout(() => setNow(Date.now()), expiresAt - Date.now() + 1)
    return () => window.clearTimeout(timer)
  }, [expiresAt])

  const amountRaw = zcash?.amountRaw ?? intent?.primaryAmount?.amountRaw
  const destination = zcash?.quote.depositAddress ?? intent?.recipient?.address
  const quoteAmountsValid =
    /^\d+$/.test(quote.amountOut) &&
    /^\d+$/.test(quote.minAmountOut) &&
    BigInt(quote.minAmountOut) <= BigInt(quote.amountOut)
  const valid = zcash
    ? zcash.amountRaw === quote.amountIn &&
      zcash.quote.depositAddress === quote.depositAddress &&
      zcash.quoteBinding.depositAddress === quote.depositAddress &&
      zcash.quoteBinding.refundTo === zcash.source.refundAddress &&
      zcash.quoteBinding.recipient === recipient &&
      zcash.quoteBinding.expectedAmountOut === quote.amountOut &&
      zcash.quoteBinding.minAmountOut === quote.minAmountOut &&
      !!recipient &&
      !!zcash.fee &&
      Number.isFinite(expiresAt) &&
      expiresAt > now &&
      quoteAmountsValid
    : !!amountRaw &&
      amountRaw === quote.amountIn &&
      intent?.primaryAmount?.assetId === transfer?.source.asset.asset.id &&
      intent?.recipient?.chainId === transfer?.source.chain.chain.id &&
      !!destination &&
      destination === quote.depositAddress &&
      binding?.provider === 'near-intents' &&
      binding.kind === 'swap' &&
      binding.depositAddress === quote.depositAddress &&
      binding.origin.assetId === transfer?.source.asset.asset.id &&
      binding.refundAddress === transfer?.source.refundAddress &&
      binding.destination.recipient === recipient &&
      binding.destination.expectedAmountRaw === quote.amountOut &&
      binding.destination.minimumAmountRaw === quote.minAmountOut &&
      !!recipient &&
      !!fee &&
      intent?.feeLimit?.assetId === transfer?.source.networkFeeAsset.asset.id &&
      Number.isFinite(expiresAt) &&
      expiresAt > now &&
      quoteAmountsValid
  const sourceAmount =
    amountRaw && source ? formatBaseUnitDecimalAmount(amountRaw, source.decimals) : '—'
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
        <GasStationReviewRow
          label={t('common.send')}
          value={`${sourceAmount} ${source?.symbol ?? '—'}`}
        />
        <GasStationReviewRow
          label={prepared.family === 'evm' ? t('send.maxNetworkFee') : t('send.networkFee')}
          value={
            zcash
              ? `${zcash.fee} ${zcash.source.asset.metadata.symbol}`
              : fee
                ? `${fee.amount} ${fee.symbol}`
                : '—'
          }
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
