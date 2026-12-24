import { Icon } from '@iconify/react'
import { cn } from '@/lib/utils'
import { ChainIcon } from './ChainIcon'

export function NetworkSelectorTrigger({
  name,
  icon,
  onSelect,
  disabled,
  ariaLabel,
  iconSize = 16,
  className
}: {
  readonly name: string
  readonly icon?: string
  readonly onSelect?: () => void
  readonly disabled?: boolean
  readonly ariaLabel?: string
  readonly iconSize?: number
  readonly className?: string
}) {
  const content = (
    <>
      {icon && (
        <ChainIcon
          chain={icon}
          width={iconSize}
          height={iconSize}
          className="shrink-0 rounded"
          showTooltip={false}
        />
      )}
      <span className="max-w-32 truncate">{name}</span>
    </>
  )
  return onSelect ? (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      onClick={onSelect}
      disabled={disabled}
      className={cn(
        'wallet-interactive inline-flex min-w-0 items-center gap-1.5 hover:text-primary disabled:opacity-50',
        className
      )}
    >
      {content}
      <Icon icon="lucide:chevron-down" width={13} height={13} className="shrink-0" aria-hidden />
    </button>
  ) : (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>{content}</span>
  )
}
