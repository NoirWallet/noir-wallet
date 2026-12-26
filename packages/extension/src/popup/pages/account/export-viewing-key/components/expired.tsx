import { useTranslation } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'

export function Expired() {
  const { t } = useTranslation()
  return (
    <div className="page-content">
      <InlineError message={t('account.viewingKeyExpired')} />
    </div>
  )
}
