import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { localizeGasStationMessage } from '@/services/gas-station/localize'
import { Button } from '@/popup/components/ui/button'
import { GasStationReviewRow } from '../components/review-row'
import type { GasStationWithdrawalIntent as WithdrawalIntent } from '@/core/gas-station/withdrawal-intent'

interface GasStationWithdrawReviewProps {
  intent: WithdrawalIntent
  estimatedReceive: string | null
  busy: boolean
  retryPending: boolean
  error: string | null
  onBack: () => void
  onConfirm: () => void
}

export function GasStationWithdrawReview({
  intent,
  estimatedReceive,
  busy,
  retryPending,
  error,
  onBack,
  onConfirm
}: GasStationWithdrawReviewProps) {
  const { t } = useTranslation()
  const confirmLabel = busy
    ? t('gasStation.submitting')
    : retryPending
      ? t('gasStation.retrySameWithdrawal')
      : t('common.confirm')

  return (
    <section aria-label={t('gasStation.reviewWithdrawal')} className="mt-[18px]">
      <dl>
        <GasStationReviewRow
          label={t('gasStation.amountIncludingFee')}
          value={`$${intent.amount}`}
        />
        <GasStationReviewRow
          label={t('gasStation.receive')}
          value={
            estimatedReceive
              ? t('gasStation.receiveOnChain', {
                  amount: estimatedReceive,
                  chain: intent.chain.toUpperCase()
                })
              : t('gasStation.tokenOnChain', {
                  token: intent.token,
                  chain: intent.chain.toUpperCase()
                })
          }
        />
        <GasStationReviewRow label={t('send.to')} value={formatSortAddress(intent.recipient)} />
      </dl>
      {error && (
        <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
          {localizeGasStationMessage(error, t)}
        </p>
      )}
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2.5">
        <Button
          type="button"
          variant="outline"
          size="wallet"
          className="border-white/10 bg-card"
          disabled={busy || retryPending}
          onClick={onBack}
        >
          {t('common.back')}
        </Button>
        <Button type="button" size="wallet" disabled={busy} isLoading={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </section>
  )
}
