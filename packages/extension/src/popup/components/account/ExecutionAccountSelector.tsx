import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'

import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'

import { cn } from '@/lib/utils'
import { Tooltip } from '@/popup/components/ui/tooltip'

function PrivateExecutionIcon({
  size = 16,
  className,
  ariaLabel
}: {
  readonly size?: number
  readonly className?: string
  readonly ariaLabel?: string
}) {
  return (
    <Icon
      icon="noir:private-assets"
      width={size}
      height={size}
      className={className}
      aria-label={ariaLabel}
    />
  )
}

export function ExecutionAccountIcon({
  mode,
  size = 16,
  className
}: {
  readonly mode: DAppExecutionMode
  readonly size?: number
  readonly className?: string
}) {
  return mode === 'private' ? (
    <PrivateExecutionIcon size={size} className={className} />
  ) : (
    <Icon icon="noir:public-assets" width={size} height={size} className={className} />
  )
}

export function ExecutionAccountBadge({
  mode,
  iconOnly = false,
  className
}: {
  readonly mode: DAppExecutionMode
  readonly iconOnly?: boolean
  readonly className?: string
}) {
  const { t } = useTranslation()
  const label = mode === 'private' ? 'Incognito' : t('portfolio.public')
  const badge = (
    <span
      aria-label={iconOnly ? label : undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md',
        iconOnly ? 'size-5' : 'gap-1 px-1.5 py-0.5 text-[10px] font-medium leading-4',
        mode === 'private' ? 'bg-private/12 text-private' : 'bg-white/7 text-muted',
        className
      )}
    >
      <ExecutionAccountIcon mode={mode} size={iconOnly ? 13 : 11} />
      {!iconOnly && label}
    </span>
  )
  return iconOnly ? <Tooltip content={label}>{badge}</Tooltip> : badge
}
