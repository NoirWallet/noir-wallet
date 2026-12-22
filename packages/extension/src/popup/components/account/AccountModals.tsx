import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation, type MessageKey } from '@/i18n'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { DatePicker } from '../ui/date-picker'
import type { Network } from '@/types'
import { resyncZcashWallet } from '@/popup/services/zcash-settings-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import dayjs from '@/lib/dayjs'
import {
  getBirthdayDateFromBlockTimestamp,
  getUtcDayStartTimestamp,
  type BirthdayHeightSource
} from '@/lib/zcash-birthday'
import { classifyError } from '@/lib/errors'
import {
  isValidZcashBirthdayHeight,
  parseZcashBirthdayHeightInput
} from '@/core/wallet/birthday-height'

type ResyncEditMode = 'height' | 'date'

interface ResyncZcashContentProps {
  walletId: string
  accountId: string
  birthdayHeight: number
  network: Network
  requiredOnNetwork?: Network
  beforeResync?: () => Promise<MessageKey | undefined>
  isActive: () => boolean
  onResynced: () => void
  close: () => void
}

export function ResyncZcashContent({
  walletId,
  accountId,
  birthdayHeight,
  network,
  requiredOnNetwork,
  beforeResync,
  isActive,
  onResynced,
  close
}: ResyncZcashContentProps) {
  const { locale, t } = useTranslation()
  const [editMode, setEditMode] = useState<ResyncEditMode>('height')
  const [resolvedHeight, setResolvedHeight] = useState(birthdayHeight)
  const [editHeight, setEditHeight] = useState(birthdayHeight > 0 ? birthdayHeight.toString() : '')
  const [selectedDate, setSelectedDate] = useState<dayjs.Dayjs | null>(null)
  const [heightSource, setHeightSource] = useState<BirthdayHeightSource>('none')
  const [birthdayDate, setBirthdayDate] = useState<dayjs.Dayjs | null>(null)
  const syncDate = selectedDate ?? birthdayDate
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lifetime = useRef<AbortController | null>(null)
  const requestInFlight = useRef(false)
  const parsedHeight = parseZcashBirthdayHeightInput(editHeight)

  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const signal = lifetime.current?.signal
    const canLoad = () => signal && !signal.aborted && isActive()

    const load = async () => {
      if (!canLoad()) return
      let height = birthdayHeight
      let source: BirthdayHeightSource = birthdayHeight > 0 ? 'stored' : 'none'

      if (height <= 0 && requiredOnNetwork === undefined) {
        const resolved = await zcashWalletRuntimeClient.resolveBirthdayHeight(walletId, accountId)
        if (!canLoad()) return
        height = resolved.height
        source = resolved.source
      }

      if (height <= 0) {
        height = 0
        source = 'none'
      }
      setResolvedHeight(height)
      if (height) setEditHeight(current => current || height.toString())
      setHeightSource(source)

      if (height === 0 || source === 'fallback') return

      try {
        const timestamp = await zcashWalletRuntimeClient.getBlockTime(height)
        if (!canLoad()) return
        setBirthdayDate(getBirthdayDateFromBlockTimestamp(timestamp))
      } catch {
        if (canLoad()) setBirthdayDate(null)
      }
    }

    void load().catch(error => {
      if (canLoad()) setError(classifyError(error).userMessage)
    })
  }, [walletId, accountId, birthdayHeight, requiredOnNetwork, isActive])

  const handleResync = async () => {
    const signal = lifetime.current?.signal
    const canSubmit = () => signal && !signal.aborted && isActive()
    if (!canSubmit() || requestInFlight.current) return
    requestInFlight.current = true
    setError(null)
    setIsLoading(true)

    try {
      let height = editMode === 'height' ? parsedHeight : resolvedHeight
      if (editMode === 'date' && syncDate) {
        height = await zcashWalletRuntimeClient.getBlockByTime(getUtcDayStartTimestamp(syncDate))
        if (!canSubmit()) return
      }

      if (!isValidZcashBirthdayHeight(height)) {
        setError(t('account.invalidHeight'))
        return
      }

      if (beforeResync) {
        const failure = await beforeResync()
        if (!canSubmit()) return
        if (failure) {
          setError(t(failure))
          return
        }
      }
      await resyncZcashWallet({ walletId, accountId, birthdayHeight: height, requiredOnNetwork })
      if (canSubmit()) onResynced()
    } catch (error) {
      if (canSubmit()) setError(classifyError(error).userMessage)
    } finally {
      requestInFlight.current = false
      if (canSubmit()) setIsLoading(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="p-3 bg-warning-surface rounded-lg border border-warning/20">
        <p className="text-xs text-warning">{t('account.resyncWarning')}</p>
      </div>

      <div>
        <div className="flex gap-3 mb-3">
          <button
            className={`text-xs font-medium px-3 py-1.5 rounded-full transition-colors ${
              editMode === 'height'
                ? 'bg-primary/15 text-primary'
                : 'bg-card text-muted hover:text-text'
            }`}
            onClick={() => {
              setEditMode('height')
              setError(null)
            }}
          >
            {t('account.birthdayHeight')}
          </button>
          <button
            className={`text-xs font-medium px-3 py-1.5 rounded-full transition-colors ${
              editMode === 'date'
                ? 'bg-primary/15 text-primary'
                : 'bg-card text-muted hover:text-text'
            }`}
            onClick={() => {
              setEditMode('date')
              setError(null)
            }}
          >
            {t('account.byDate')}
          </button>
        </div>

        {editMode === 'height' ? (
          <>
            <Input
              type="text"
              inputMode="numeric"
              aria-label={t('account.resyncHeight')}
              value={editHeight}
              onChange={e => {
                setEditHeight(e.target.value)
                setError(null)
              }}
              placeholder={t('account.heightExample')}
              className="h-[46px] rounded-xl"
            />
            {editHeight && parsedHeight === null && (
              <p role="alert" className="mt-1.5 text-xs text-destructive">
                {t('account.invalidHeight')}
              </p>
            )}
            {heightSource === 'fallback' ? (
              <p className="text-xs text-muted mt-1.5">
                {t('account.resyncTip', { height: resolvedHeight.toLocaleString(locale) })}
              </p>
            ) : birthdayDate ? (
              <p className="text-xs text-muted mt-1.5">
                {birthdayDate
                  .toDate()
                  .toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' })}
                {' · #'}
                {resolvedHeight.toLocaleString(locale)}
              </p>
            ) : requiredOnNetwork && !resolvedHeight ? (
              <p className="text-xs text-muted mt-1.5">{t('account.resyncStartRequired')}</p>
            ) : null}
          </>
        ) : (
          <DatePicker
            value={syncDate}
            onChange={date => {
              setSelectedDate(date)
              setError(null)
            }}
            ariaLabel={t('account.creationDate')}
            minDate={dayjs(network === 'mainnet' ? '2018-10-01' : '2018-01-01')}
            placeholder={t('account.selectCreationDate')}
          />
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      <div className="flex gap-3 pt-1">
        <Button variant="outline" onClick={close} disabled={isLoading} className="flex-1 h-[45px]">
          {t('common.cancel')}
        </Button>
        <Button
          variant="destructive"
          onClick={handleResync}
          isLoading={isLoading}
          disabled={
            editMode === 'height'
              ? parsedHeight === null
              : !syncDate && !isValidZcashBirthdayHeight(resolvedHeight)
          }
          className="flex-1 h-[45px]"
        >
          {t('account.resync')}
        </Button>
      </div>
    </div>
  )
}
