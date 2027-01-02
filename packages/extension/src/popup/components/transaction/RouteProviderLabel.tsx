import { Fragment, useState } from 'react'
import type { RheaSwapProviderView } from '@/core/swap/rhea-quote-view'
import { cn } from '@/lib/utils'
import { getRheaSwapProviderPresentation } from '@/services/swap/rhea/rhea-swap-client'

const iconSizes = { 20: 'size-5', 24: 'size-6', 28: 'size-7' }

export function RouteProviderLabel({
  provider,
  size = 20,
  compact = false
}: {
  readonly provider: RheaSwapProviderView
  readonly size?: keyof typeof iconSizes
  readonly compact?: boolean
}) {
  const steps = getRheaSwapProviderPresentation(provider)
  const combined = steps.length > 1
  return (
    <span
      className={cn(
        'inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle',
        combined && size !== 20 && 'basis-full',
        combined && compact && 'text-xs'
      )}
    >
      {steps.map((step, index) => (
        <Fragment key={index}>
          {index > 0 && <span className="shrink-0 text-muted">→</span>}
          <ProviderBadge {...step} size={combined ? 20 : size} />
        </Fragment>
      ))}
    </span>
  )
}

function ProviderBadge({
  name,
  iconUrls,
  size
}: {
  readonly name: string
  readonly iconUrls: readonly string[]
  readonly size: keyof typeof iconSizes
}) {
  const [failedIcons, setFailedIcons] = useState<readonly string[]>([])
  const iconUrl = iconUrls.find(url => !failedIcons.includes(url))

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {iconUrl ? (
        <img
          key={iconUrl}
          src={iconUrl}
          crossOrigin="anonymous"
          referrerPolicy="no-referrer"
          alt=""
          width={size}
          height={size}
          className={cn('shrink-0 rounded object-contain', iconSizes[size])}
          onError={() =>
            setFailedIcons(current => (current.includes(iconUrl) ? current : [...current, iconUrl]))
          }
        />
      ) : (
        <span
          className={cn(
            'flex shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-bold',
            iconSizes[size]
          )}
          aria-hidden="true"
        >
          {name.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
    </span>
  )
}
