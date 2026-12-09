import { Icon } from '@iconify/react'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/popup/components/ui/skeleton'
import {
  formatBalanceTransferFee,
  type BalanceTransferEstimate
} from '@/popup/services/balance-transfer-estimate'

export function MethodCard({
  title,
  detail,
  recommended,
  selected,
  estimate,
  fee,
  loading,
  disabled,
  unavailableReason,
  onClick
}: {
  title: 'Cluster' | 'Directly'
  detail: string
  recommended: boolean
  selected: boolean
  estimate: BalanceTransferEstimate | null
  fee: ReturnType<typeof formatBalanceTransferFee>
  loading?: boolean
  disabled?: boolean
  unavailableReason?: string | null
  onClick: () => void
}) {
  const networkFee =
    'networkFee' in fee && typeof fee.networkFee === 'string' ? fee.networkFee : null
  return (
    <button
      type="button"
      role="radio"
      aria-label={title}
      aria-checked={selected}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'relative flex min-w-0 flex-col rounded-xl border bg-wallet-surface px-3 py-3 text-left text-xs leading-4 disabled:cursor-not-allowed disabled:opacity-50 max-[359px]:px-2',
        selected ? 'border-primary/60' : 'border-white/10'
      )}
    >
      {recommended && !disabled && (
        <span className="absolute -top-2.5 left-3 rounded-full bg-primary px-2 py-0.5 text-primary-foreground">
          Recommended
        </span>
      )}
      <span className="flex items-center justify-between gap-1 font-medium leading-[18px]">
        <span>{title}</span>
        <Icon
          icon={selected ? 'lucide:circle-check' : 'lucide:circle'}
          width={17}
          height={17}
          className={selected ? 'text-primary' : 'text-muted'}
        />
      </span>
      <span className="mt-2 text-muted">{unavailableReason ?? detail}</span>
      <span className="mt-4 flex justify-between gap-2">
        <span className="text-muted">Privacy</span>
        <span>{title === 'Cluster' ? 'Strong' : 'Standard'}</span>
      </span>
      <span className="mt-2 flex justify-between gap-1">
        <span className="shrink-0 text-muted">Time</span>
        <span className="min-w-0 text-right">
          {loading ? (
            <Skeleton className="ml-auto h-4 w-12 max-w-full" />
          ) : (
            <span className="block">{estimate?.time ?? '—'}</span>
          )}
        </span>
      </span>
      <span className="mt-2 flex justify-between gap-2">
        <span className="shrink-0 text-muted">Fee</span>
        <span className="min-w-0 break-words text-right">
          {loading ? (
            <Skeleton className="ml-auto h-4 w-20 max-w-full" />
          ) : (
            <>
              <span className="block">{fee.value}</span>
            </>
          )}
        </span>
      </span>
      {networkFee && !loading && (
        <span className="mt-2 flex justify-between gap-2">
          <span className="shrink-0 text-muted">Network fee</span>
          <span className="min-w-0 break-words text-right">{networkFee}</span>
        </span>
      )}
    </button>
  )
}
