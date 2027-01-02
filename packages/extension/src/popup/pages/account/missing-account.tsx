import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'

export function MissingAccount({
  title
}: {
  title: 'portfolio.address' | 'portfolio.zcashSettings'
}) {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <PageHeader title={t(title)} showBack />
      <div className="flex flex-1 items-center justify-center px-5">
        <p className="text-center text-muted">{t('portfolio.noAccount')}</p>
      </div>
    </div>
  )
}
