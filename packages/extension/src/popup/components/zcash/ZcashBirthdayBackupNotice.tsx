import { Icon } from '@iconify/react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { Link } from 'react-router-dom'
import { zcashSettingsPath } from '@/services/account/account-network-presentation'
import {
  acknowledgeZcashBirthdayBackup,
  readZcashBirthdayBackup,
  type ZcashBirthdayBackupAccount
} from '@/services/birthday-registry/client'

export function ZcashBirthdayBackupNotice({ walletId, accountId }: ZcashBirthdayBackupAccount) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(false)
  const disclosure = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    void readZcashBirthdayBackup({ walletId, accountId })
      .then(preference => {
        if (active && preference.enabled && !preference.notified) setVisible(true)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [walletId, accountId])

  useEffect(() => {
    const element = disclosure.current
    if (!visible || !element) return
    const observer = new IntersectionObserver(
      entries => {
        if (
          !entries.some(
            entry => entry.intersectionRatio >= 0.5 && (!('isVisible' in entry) || entry.isVisible)
          )
        )
          return
        observer.disconnect()
        void acknowledgeZcashBirthdayBackup({ walletId, accountId }).catch(() => {})
      },
      { threshold: 0.5, trackVisibility: true, delay: 150 } as IntersectionObserverInit
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [visible, walletId, accountId])

  if (!visible) return null

  return (
    <aside className="relative mx-4 mb-4 shrink-0 rounded-xl border border-border bg-card px-3 py-2.5">
      <div ref={disclosure} role="status" className="mr-9">
        <p className="text-sm font-medium">{t('networks.birthdayBackupOn')}</p>
        <p className="mt-1 text-xs leading-4 text-muted">{t('networks.birthdayBackupPrivacy')}</p>
      </div>
      <Link
        to={zcashSettingsPath(walletId, accountId)}
        className="mt-1 inline-flex min-h-8 items-center rounded text-xs font-medium text-primary focus-visible:outline-2 focus-visible:outline-primary"
      >
        {t('networks.manageBirthdayBackup')}
      </Link>
      <button
        type="button"
        aria-label={t('common.dismissNotification')}
        className="wallet-interactive absolute right-2 top-2 flex size-8 items-center justify-center rounded text-muted hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary"
        onClick={() => setVisible(false)}
      >
        <Icon icon="lucide:x" width={16} height={16} aria-hidden />
      </button>
    </aside>
  )
}
