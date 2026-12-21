import { useId, useState, type ReactNode } from 'react'
import providerMark from '@/images/figma-near-confidential.svg'
import chevron from '@/images/chevron.svg'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'

export interface ConfidentialRouteDetailsProps {
  readonly networkFee?: ReactNode
  readonly estimatedTime?: ReactNode
  readonly payAtMost?: ReactNode | null
}

const revealMotion =
  'duration-[220ms] ease-[cubic-bezier(0.2,0.7,0.25,1)] motion-reduce:transition-none'

function routeValue(value: ReactNode): ReactNode {
  if (value === undefined || value === null || value === false || value === '') return '—'
  return value
}

function RouteDetailRow({
  label,
  children
}: {
  readonly label: string
  readonly children: ReactNode
}) {
  return (
    <div className="flex h-4 items-center justify-between gap-3">
      <span className="shrink-0 text-xs font-normal leading-4 text-wallet-field-label">
        {label}
      </span>
      <span className="min-w-0 text-right text-xs font-normal leading-4 whitespace-nowrap text-foreground">
        {children}
      </span>
    </div>
  )
}

function ProviderSummary({ expanded }: { readonly expanded: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      <span className="inline-grid text-xs font-normal leading-4 text-wallet-field-label">
        <span
          aria-hidden={expanded}
          className={cn(
            'col-start-1 row-start-1 transition-opacity',
            revealMotion,
            expanded && 'opacity-0'
          )}
        >
          {t('send.fee')}
        </span>
        <span
          aria-hidden={!expanded}
          className={cn(
            'col-start-1 row-start-1 transition-opacity',
            revealMotion,
            !expanded && 'opacity-0'
          )}
        >
          {t('send.provider')}
        </span>
      </span>
      <span className="inline-flex items-center text-xs font-normal leading-4 text-foreground">
        <img
          src={providerMark}
          alt=""
          width={16}
          height={16}
          className="mr-1.5 max-w-none shrink-0"
        />
        Confidential
        <img
          src={chevron}
          alt=""
          width={7.65079}
          height={4.03817}
          className={cn(
            'ml-[5px] max-w-none shrink-0 transition-transform',
            revealMotion,
            expanded && 'rotate-180'
          )}
        />
      </span>
    </>
  )
}

export function ConfidentialRouteDetails({
  networkFee,
  estimatedTime,
  payAtMost
}: ConfidentialRouteDetailsProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()

  return (
    <div className="rounded-[10px] border border-white/20">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded(open => !open)}
        className={cn(
          'flex w-full items-start justify-between pt-4 pl-[15px] pr-2.5 text-left transition-[height]',
          revealMotion,
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary',
          expanded ? 'h-[48px]' : 'h-[50px]'
        )}
      >
        <ProviderSummary expanded={expanded} />
      </button>
      {/* 0fr/1fr animates the row height without measuring the content. */}
      <div
        id={detailsId}
        inert={!expanded}
        className={cn(
          'grid transition-[grid-template-rows,opacity]',
          revealMotion,
          expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div
            className={cn(
              'flex flex-col gap-4 pb-[15px] pl-[15px] pr-2.5 transition-transform',
              revealMotion,
              expanded ? 'translate-y-0' : '-translate-y-1'
            )}
          >
            <RouteDetailRow label={t('send.networkFee')}>{routeValue(networkFee)}</RouteDetailRow>
            <RouteDetailRow
              label={t(payAtMost !== undefined ? 'send.youPayAtMost' : 'send.estimatedTime')}
            >
              {routeValue(payAtMost === undefined ? estimatedTime : payAtMost)}
            </RouteDetailRow>
          </div>
        </div>
      </div>
    </div>
  )
}
