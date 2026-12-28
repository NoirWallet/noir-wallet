import { useTranslation } from '@/i18n'
import { localizeGasStationMessage } from '@/services/gas-station/localize'
import { Button } from '@/popup/components/ui/button'
import { GasStationReviewRow } from '../components/review-row'
import type { WithdrawalIntent } from '@/core/gas-station/asset-withdrawal-intent'

interface GasStationWithdrawReviewProps {
  intent: WithdrawalIntent
  symbol: string
  chainLabel: string
  estimatedReceive: string | null
  busy: boolean
  retryPending: boolean
  error: string | null
  onBack: () => void
  onConfirm: () => void
}

export function GasStationWithdrawReview({
  intent,
  symbol,
  chainLabel,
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
                  chain: chainLabel
                })
              : t('gasStation.tokenOnChain', {
                  token: symbol,
                  chain: chainLabel
                })
          }
        />
        <GasStationReviewRow label={t('send.to')} value={intent.recipient} />
      </dl>
      {'asset_id' in intent && (
        <p className="mt-3 text-sm leading-5 text-[#A7A9AF]">
          {t('gasStation.withdrawalMemoWarning')}
        </p>
      )}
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
