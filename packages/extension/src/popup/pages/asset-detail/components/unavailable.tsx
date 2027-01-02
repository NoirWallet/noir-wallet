import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { InlineError } from '@/popup/components/common/InlineError'

export function Unavailable({
  refreshFailed,
  onRetry
}: {
  readonly refreshFailed: boolean
  readonly onRetry: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <PageHeader title={t('portfolio.assetDetails')} showBack />
      <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
        <Icon icon="lucide:circle-alert" width={40} height={40} className="text-muted" />
        <p className={cn('mt-4 text-base font-medium', !refreshFailed && 'text-muted')}>
          {t('portfolio.assetUnavailable')}
        </p>
        {refreshFailed ? (
          <InlineError
            message={t('portfolio.refreshAssetFailed')}
            retryLabel={t('common.retry')}
            onRetry={onRetry}
            className="mt-4 w-full text-left"
          />
        ) : (
          <p className="mt-1 text-sm leading-5 text-muted">{t('portfolio.assetNotInAccount')}</p>
        )}
      </div>
    </div>
  )
}
