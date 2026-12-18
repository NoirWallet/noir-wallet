import { useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { english } from '@/i18n/translator'
import { PageHeader } from '../../components/common/PageHeader'
import { Button } from '../../components/ui/button'
import { toast } from '@/store/toast-store'
import { TimeoutError } from '@/lib/async-utils'
import { TELEGRAM_SUPPORT_URL } from '@/config/social-links'
import { DIAGNOSTIC_LOG_MAX_ENTRIES, downloadDiagnosticLogs } from '@/lib/logger'

export function Help() {
  const { locale, t } = useTranslation()
  const [isDownloading, setIsDownloading] = useState(false)

  const handleDownload = async () => {
    if (isDownloading) return
    setIsDownloading(true)
    try {
      const count = await downloadDiagnosticLogs()
      toast.success(
        t('settings.logsDownloaded'),
        t(count === 1 ? 'settings.logEntryExported' : 'settings.logEntriesExported', { count })
      )
    } catch (error) {
      toast.error(
        t('settings.downloadFailed'),
        error instanceof TimeoutError
          ? t('settings.logExportTimeout')
          : error instanceof Error && error.message !== english('settings.logExportFailed')
            ? error.message
            : t('settings.logExportFailed')
      )
    } finally {
      setIsDownloading(false)
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={t('settings.help')} showBack />

      <div className="page-content">
        <div className="space-y-3 rounded-lg bg-card p-4">
          <p className="text-xs leading-relaxed text-muted">{t('settings.logDescription')}</p>
          <p className="text-xs leading-relaxed text-muted">
            {t('settings.logPrivacy', { count: DIAGNOSTIC_LOG_MAX_ENTRIES.toLocaleString(locale) })}
          </p>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            isLoading={isDownloading}
            onClick={handleDownload}
          >
            {!isDownloading && <Icon icon="lucide:download" width={16} height={16} />}
            {t(isDownloading ? 'settings.preparing' : 'settings.downloadLogs')}
          </Button>
        </div>
      </div>

      <div className="page-footer grid grid-cols-2 gap-3">
        <Button asChild variant="outline" className="h-[45px] min-w-0 px-3">
          <a href={TELEGRAM_SUPPORT_URL} target="_blank" rel="noopener noreferrer">
            <Icon icon="lucide:send" width={16} height={16} />
            Telegram
          </a>
        </Button>
        <Button asChild className="h-[45px] min-w-0 px-3">
          <a href="https://app.zknoir.com/?zendesk=1" target="_blank" rel="noopener noreferrer">
            <Icon icon="lucide:life-buoy" width={16} height={16} />
            {t('settings.support')}
          </a>
        </Button>
      </div>
    </div>
  )
}
