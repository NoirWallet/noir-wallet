import { cn } from '@/lib/utils'

export function ReviewValueSkeleton({ className }: { readonly className?: string }) {
  return <span className={cn('inline-block h-4 animate-pulse rounded bg-card', className)} />
}
