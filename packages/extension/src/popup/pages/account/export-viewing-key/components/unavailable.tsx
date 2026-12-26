import { useTranslation } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'

export function Unavailable() {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <PageHeader title={t('account.viewingKeyTitle')} showBack />
      <div className="page-content">
        <InlineError message={t('account.viewingKeyUnavailable')} />
      </div>
    </div>
  )
}
