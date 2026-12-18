import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'

export function SecretTextBlock({
  value,
  visible,
  onVisibleChange,
  formatLabel,
  leading,
  title
}: {
  readonly value: string
  readonly visible: boolean
  readonly onVisibleChange: (visible: boolean) => void
  readonly formatLabel?: string
  readonly leading?: ReactNode
  readonly title?: ReactNode
}) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex min-w-0 items-center gap-2.5">
          {leading}
          <div className="min-w-0">
            {title}
            <p className="text-xs uppercase tracking-wide text-muted">{formatLabel}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onVisibleChange(!visible)}
          className="flex items-center gap-1.5 text-xs text-muted"
        >
          <Icon icon={visible ? 'lucide:eye-off' : 'lucide:eye'} width={16} height={16} />
          {visible ? 'Hide' : 'Reveal'}
        </button>
      </div>
      <p
        className={`max-h-48 overflow-y-auto break-all font-mono text-sm leading-6 ${
          visible ? '' : 'select-none blur-[7px]'
        }`}
      >
        {value}
      </p>
    </div>
  )
}
