import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'

export function AddressValue({
  value,
  className
}: {
  readonly value: string
  readonly className?: string
}) {
  return (
    <span className={cn('block min-w-0 truncate', className)} title={value} aria-label={value}>
      {formatSortAddress(value)}
    </span>
  )
}
