import { useTranslation } from '@/i18n'
import { DatePicker } from '@/popup/components/ui/date-picker'
import { Input } from '@/popup/components/ui/input'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import dayjs from '@/lib/dayjs'
import type { ZcashHistory } from '../utils/zcash-history'

export function ZcashHistorySection({
  history,
  date,
  height,
  recoveryFloor,
  saving,
  onHistoryChange,
  onDateChange,
  onHeightChange
}: {
  readonly history: ZcashHistory
  readonly date: dayjs.Dayjs | null
  readonly height: string
  readonly recoveryFloor: number
  readonly saving: boolean
  readonly onHistoryChange: (history: ZcashHistory) => void
  readonly onDateChange: (date: dayjs.Dayjs | null) => void
  readonly onHeightChange: (height: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="mt-5 border-t border-border pt-4">
      <h2 className="text-sm font-medium">{t('account.zcashHistory')}</h2>
      <div
        role="radiogroup"
        aria-label={t('account.zcashHistory')}
        className="mt-3 grid grid-cols-3 gap-2"
      >
        {(
          [
            ['new', t('account.newHistory')],
            ['date', t('onboarding.date')],
            ['height', t('onboarding.blockHeight')]
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={history === value}
            disabled={saving}
            onClick={() => onHistoryChange(value)}
            className={`min-h-10 rounded-md border px-2 text-xs ${history === value ? 'border-primary text-foreground' : 'border-border text-muted'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {history === 'date' && (
        <div className="mt-4">
          <label className="mb-2 block text-sm text-muted">{t('account.firstTransaction')}</label>
          <DatePicker
            value={date}
            onChange={onDateChange}
            minDate={dayjs(DEFAULT_NETWORK === 'mainnet' ? '2018-10-01' : '2018-01-01')}
            ariaLabel={t('account.firstTransactionDate')}
          />
        </div>
      )}
      {history === 'height' && (
        <div className="mt-4">
          <label className="mb-2 block text-sm text-muted">{t('account.zcashHeight')}</label>
          <Input
            type="text"
            inputMode="numeric"
            value={height}
            onChange={event => onHeightChange(event.target.value)}
            placeholder={t('onboarding.minimumHeight', {
              height: recoveryFloor.toLocaleString()
            })}
            aria-label={t('account.zcashBirthday')}
          />
        </div>
      )}
    </div>
  )
}
