import { useTranslation } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { ListSkeleton } from '@/popup/components/ui/skeleton'

export function ListStatus({
  loading,
  catalogError,
  networksLoading,
  onRetry
}: {
  loading: boolean
  catalogError: boolean
  networksLoading: boolean
  onRetry: () => void
}) {
  const { t } = useTranslation()
  if (loading) {
    return <ListSkeleton rows={4} label={t('account.loadingWallets')} card />
  }
  if (catalogError) {
    return (
      <InlineError
        message={t('account.loadFailed')}
        onRetry={onRetry}
        retrying={networksLoading}
        className="mb-4"
      />
    )
  }
  return <div className="text-center py-8 text-muted">{t('account.noWallets')}</div>
}
