import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'

export function Loading() {
  const { t } = useTranslation()
  return (
    <div
      className="page-container items-center justify-center"
      role="status"
      aria-label={t('portfolio.loadingAccount')}
    >
      <Icon icon="lucide:loader-circle" width={22} className="animate-spin text-muted" />
    </div>
  )
}
