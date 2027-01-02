import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ListSkeleton, Skeleton } from '@/popup/components/ui/skeleton'

export function Loading() {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <PageHeader title={t('portfolio.assetDetails')} showBack />
      <div
        role="status"
        aria-label={t('portfolio.loadingAsset')}
        className="page-content space-y-4"
      >
        <div className="flex flex-col items-center pt-1">
          <Skeleton className="size-12 rounded-full" />
          <Skeleton className="mt-4 h-7 w-36" />
          <Skeleton className="mt-2 h-3 w-24" />
        </div>
        <div className="flex justify-center gap-8 py-1">
          <Skeleton className="size-11 rounded-full" />
          <Skeleton className="size-11 rounded-full" />
        </div>
        <div className="border-t border-border pt-4">
          <Skeleton className="h-7 w-24" />
          <Skeleton className="mt-2 h-3 w-16" />
          <Skeleton className="mt-2 h-24 rounded-xl" />
        </div>
        <div className="border-t border-border pt-4">
          <Skeleton className="h-4 w-24" />
          <ListSkeleton
            rows={2}
            label={t('portfolio.loadingActivity')}
            className="mt-2 px-0 py-1"
          />
        </div>
      </div>
    </div>
  )
}
