import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'

export function Unavailable() {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <PageHeader title={t('settings.networks')} showBack />
      <div className="page-content flex items-center justify-center text-sm text-muted">
        {t('account.unavailable')}
      </div>
    </div>
  )
}
