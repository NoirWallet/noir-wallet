import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { Input } from '../ui/input'
import { Button } from '../ui/button'
import { DatePicker } from '../ui/date-picker'
import { lightwalletd } from '@/infrastructure/chains/zcash/lightwalletd-client'
import { getUtcDayStartTimestamp } from '@/lib/zcash-birthday'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/lib/runtime-network'
import dayjs from '@/lib/dayjs'
import { findLatestHeightIfBeyondTip } from '@/popup/services/import-zcash-history-selection'

export type SyncStart =
  | { readonly type: 'height'; readonly height?: number }
  | { readonly type: 'date'; readonly height?: number; readonly date: dayjs.Dayjs | null }

interface SyncOptionsModalProps {
  onConfirm: (selection: SyncStart) => void
  initialSelection?: SyncStart
}

export function SyncOptionsModal({ onConfirm, initialSelection }: SyncOptionsModalProps) {
  const { locale, t } = useTranslation()
  const [syncType, setSyncType] = useState<SyncStart['type']>(initialSelection?.type ?? 'date')
  const [syncDate, setSyncDate] = useState<dayjs.Dayjs | null>(() =>
    initialSelection?.type === 'date' ? initialSelection.date : dayjs().startOf('day')
  )
  const [syncHeight, setSyncHeight] = useState(initialSelection?.height?.toString() ?? '')
  const [isLoading, setIsLoading] = useState(false)
  const [lookupFailed, setLookupFailed] = useState(false)
  const [latestHeight, setLatestHeight] = useState<number | null>(null)
  const activeRequest = useRef<AbortController | null>(null)

  useEffect(() => () => activeRequest.current?.abort(), [])

  const cancelLookup = () => {
    activeRequest.current?.abort()
    activeRequest.current = null
    setIsLoading(false)
    setLatestHeight(null)
  }

  const handleConfirm = async () => {
    cancelLookup()
    setLookupFailed(false)
    setIsLoading(true)
    const controller = new AbortController()
    activeRequest.current = controller
    try {
      const client = lightwalletd(getNetworkConfig(DEFAULT_NETWORK), {
        signal: controller.signal
      })
      let height: number | undefined

      if (syncType === 'height') {
        const parsed = parseInt(syncHeight.replace(/,/g, ''), 10)
        height = isNaN(parsed) || parsed < 0 ? undefined : parsed
        const latest =
          height === undefined
            ? null
            : await findLatestHeightIfBeyondTip(height, timestamp =>
                client.getBlockHeightByTime(timestamp)
              )
        if (latest !== null) {
          if (activeRequest.current === controller) setLatestHeight(latest)
          return
        }
      } else if (syncDate) {
        height = await client.getBlockHeightByTime(getUtcDayStartTimestamp(syncDate))
      }

      if (activeRequest.current === controller && !controller.signal.aborted) {
        onConfirm(
          syncType === 'date'
            ? { type: 'date', height, date: syncDate }
            : { type: 'height', height }
        )
      }
    } catch (err) {
      if (activeRequest.current === controller && !controller.signal.aborted) {
        console.error('Failed to get block height:', err)
        setLookupFailed(true)
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null
        setIsLoading(false)
      }
    }
  }

  return (
    <div className="space-y-6 pt-4">
      <div className="flex gap-4 border-b border-border/50 pb-2">
        <button
          className={`text-sm font-medium pb-2 -mb-2.5 transition-colors ${
            syncType === 'date'
              ? 'text-primary border-b-2 border-primary'
              : 'text-muted hover:text-text'
          }`}
          onClick={() => {
            cancelLookup()
            setSyncType('date')
            setLookupFailed(false)
          }}
        >
          {t('networks.registrationDate')}
        </button>
        <button
          className={`text-sm font-medium pb-2 -mb-2.5 transition-colors ${
            syncType === 'height'
              ? 'text-primary border-b-2 border-primary'
              : 'text-muted hover:text-text'
          }`}
          onClick={() => {
            cancelLookup()
            setSyncType('height')
            setLookupFailed(false)
          }}
        >
          {t('account.birthdayHeight')}
        </button>
      </div>

      {syncType === 'date' ? (
        <div className="space-y-2">
          <DatePicker
            value={syncDate}
            onChange={value => {
              cancelLookup()
              setSyncDate(value)
            }}
            ariaLabel={t('account.creationDate')}
            minDate={dayjs(DEFAULT_NETWORK === 'mainnet' ? '2018-10-01' : '2018-01-01')}
            placeholder={t('account.selectCreationDate')}
            locale={locale === 'en' ? undefined : locale}
            previousMonthLabel={t('onboarding.previousMonth')}
            nextMonthLabel={t('onboarding.nextMonth')}
          />
          <p className="text-xs text-muted">{t('networks.creationDateHint')}</p>
        </div>
      ) : (
        <div className="space-y-2">
          <Input
            type="number"
            value={syncHeight}
            onChange={e => {
              cancelLookup()
              setSyncHeight(e.target.value)
            }}
            placeholder={t('account.heightExample')}
            className="w-full h-[45px]"
          />
          <p className="text-xs text-muted">{t('networks.heightHint')}</p>
        </div>
      )}

      {latestHeight !== null && (
        <p role="alert" className="text-xs text-destructive">
          {t('onboarding.heightBeyondTip', { height: latestHeight.toLocaleString(locale) })}
        </p>
      )}
      {lookupFailed && <p className="text-xs text-destructive">{t('networks.heightFailed')}</p>}

      <div className="flex justify-end gap-3 pt-2">
        <Button className="w-full" onClick={handleConfirm} isLoading={isLoading} size="lg">
          {t('common.confirm')}
        </Button>
      </div>
    </div>
  )
}
