import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import { InlineError } from '../common/InlineError'
import { Skeleton } from '../ui/skeleton'
import { Switch } from '../ui/switch'
import {
  readZcashBirthdayBackup,
  setZcashBirthdayBackup,
  type ZcashBirthdayBackupAccount,
  type ZcashBirthdayBackupPreference
} from '@/services/birthday-registry/client'

export function ZcashBirthdayBackupSetting({ walletId, accountId }: ZcashBirthdayBackupAccount) {
  const { t } = useTranslation()
  const [preference, setPreference] = useState<ZcashBirthdayBackupPreference | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)

  useEffect(() => {
    let active = true
    void readZcashBirthdayBackup({ walletId, accountId })
      .then(result => {
        if (active) setPreference(result)
      })
      .catch(() => {
        if (active) setLoadFailed(true)
      })
    return () => {
      active = false
    }
  }, [walletId, accountId, loadAttempt])

  const toggle = async () => {
    if (!preference || saving) return
    setSaving(true)
    setSaveFailed(false)
    try {
      setPreference(await setZcashBirthdayBackup({ walletId, accountId }, !preference.enabled))
    } catch {
      setSaveFailed(true)
    } finally {
      setSaving(false)
    }
  }

  if (loadFailed) {
    return (
      <InlineError
        className="my-2"
        message={t('networks.birthdayBackupLoadFailed')}
        onRetry={() => {
          setLoadFailed(false)
          setLoadAttempt(attempt => attempt + 1)
        }}
      />
    )
  }

  return (
    <>
      {preference ? (
        <button
          type="button"
          role="switch"
          aria-checked={preference.enabled}
          disabled={saving}
          onClick={() => void toggle()}
          className="wallet-interactive flex min-h-10 w-full items-center justify-between gap-3 rounded text-left text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
        >
          {t('networks.birthdayBackup')}
          <Switch checked={preference.enabled} size="sm" />
        </button>
      ) : (
        <div className="flex min-h-10 items-center justify-between gap-3 text-sm">
          <span>{t('networks.birthdayBackup')}</span>
          <Skeleton className="h-5 w-9 rounded-full" />
        </div>
      )}
      {preference && !preference.notified && (
        <p className="mb-2 text-xs leading-4 text-muted">{t('networks.birthdayBackupPrivacy')}</p>
      )}
      {saveFailed && <InlineError message={t('networks.birthdayBackupSaveFailed')} />}
    </>
  )
}
