import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'

export function TransferBalanceOption({
  label,
  ariaLabel,
  icon,
  address,
  addressFamily,
  balance,
  selected = false,
  disabled,
  onSelect
}: {
  label: string
  ariaLabel?: string
  icon: ReactNode
  address?: string
  addressFamily?: 'near' | 'evm' | 'zcash'
  balance?: string | null
  selected?: boolean
  disabled: boolean
  onSelect?: () => void
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'wallet-interactive flex min-h-[65px] w-full items-center justify-between gap-3 rounded-lg border bg-white/5 px-3 py-2 text-left enabled:hover:bg-wallet-selected focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-45',
        selected ? 'border-primary bg-wallet-selected ring-1 ring-primary' : 'border-white/10'
      )}
    >
      <span className="min-w-0">
        <span className="flex items-center gap-2 text-base font-medium leading-[21px]">
          <span className="shrink-0" aria-hidden="true">
            {icon}
          </span>
          <span>{label}</span>
        </span>
        {address !== undefined && (
          <span
            className="mt-1 flex min-w-0 items-baseline gap-1 font-mono text-xs font-medium leading-4 text-muted"
            title={address || undefined}
          >
            {address && addressFamily ? <span className="shrink-0">{addressFamily}:</span> : null}
            <span className="truncate">{address ? formatSortAddress(address) : '—'}</span>
          </span>
        )}
      </span>
      <span className="flex max-w-[48%] shrink-0 items-center gap-2">
        {balance !== undefined && (
          <span
            className={cn(
              'min-w-0 break-words text-right text-base font-medium',
              !balance && 'text-muted'
            )}
          >
            {balance ?? '—'}
          </span>
        )}
        {selected && (
          <Icon icon="lucide:check" width={16} height={16} className="shrink-0 text-primary" />
        )}
      </span>
    </button>
  )
}
