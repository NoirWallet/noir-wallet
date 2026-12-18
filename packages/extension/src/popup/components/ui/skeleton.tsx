import { cn } from '@/lib/utils'
import { useTranslation } from '@/i18n'

const skeletonClassName = 'animate-pulse rounded-md bg-white/[0.08] motion-reduce:animate-none'

export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...props} aria-hidden="true" className={cn(skeletonClassName, className)} />
}

export function BalanceSkeleton({ className }: { readonly className?: string }) {
  const { t } = useTranslation()
  return (
    <span
      role="status"
      aria-label={t('transaction.loadingBalance')}
      className={cn(skeletonClassName, 'inline-block h-3 w-12 max-w-full align-middle', className)}
    />
  )
}

export function ListSkeleton({
  rows = 3,
  label,
  className,
  card = false
}: {
  readonly rows?: number
  readonly label?: string
  readonly className?: string
  readonly card?: boolean
}) {
  const { t } = useTranslation()
  return (
    <div
      role="status"
      aria-label={label ?? t('common.loading')}
      className={cn('space-y-2', className)}
    >
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className={cn(
            'flex min-h-14 items-center gap-3 px-1 py-2.5',
            card && 'rounded-xl bg-card px-3'
          )}
        >
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-2.5 w-20 bg-white/[0.05]" />
          </div>
          <div className="shrink-0 space-y-2">
            <Skeleton className="ml-auto h-3 w-16" />
            <Skeleton className="ml-auto h-2.5 w-12 bg-white/[0.05]" />
          </div>
        </div>
      ))}
    </div>
  )
}
