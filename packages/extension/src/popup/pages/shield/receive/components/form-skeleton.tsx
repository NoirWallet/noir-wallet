import { ShieldReceiveAddressSkeleton } from '@/popup/components/portfolio/ShieldReceiveAddress'
import { Skeleton } from '@/popup/components/ui/skeleton'

export function FormSkeleton() {
  return (
    <div className="space-y-2.5 pt-[14px]">
      <Skeleton className="h-[62px] w-full rounded-xl" />
      <Skeleton className="h-[62px] w-full rounded-xl" />
      <Skeleton className="h-[62px] w-full rounded-xl" />
      <ShieldReceiveAddressSkeleton />
    </div>
  )
}
