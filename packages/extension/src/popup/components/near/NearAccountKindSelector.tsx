import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import type { NearAccountKind } from './near-account-ui-model'

const OPTIONS = [
  { kind: 'named', labelKey: 'nearAccountKindNamed' },
  { kind: 'implicit', labelKey: 'nearAccountKindImplicit' }
] as const

export function NearAccountKindSelector({
  value,
  onChange,
  disabled = false,
  kinds = ['named', 'implicit'],
  implicitAddress
}: {
  readonly value: NearAccountKind
  readonly onChange: (kind: NearAccountKind) => void
  readonly disabled?: boolean
  readonly kinds?: readonly NearAccountKind[]
  readonly implicitAddress?: string
}) {
  const { t } = useOnboardingTranslation()
  const visible = OPTIONS.filter(option => kinds.includes(option.kind))
  return (
    <div role="radiogroup" aria-label={t('nearAccountKindLabel')} className="grid gap-3">
      {visible.map(option => {
        const selected = value === option.kind
        const address = option.kind === 'implicit' ? implicitAddress : undefined
        return (
          <button
            key={option.kind}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(option.kind)}
            className={cn(
              'flex min-h-12 items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              'disabled:cursor-not-allowed disabled:opacity-50',
              selected
                ? 'border-primary bg-primary/10 text-foreground'
                : 'border-white/10 bg-card text-muted hover:bg-accent'
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'flex size-4 shrink-0 items-center justify-center rounded-full border-2',
                selected ? 'border-primary' : 'border-muted'
              )}
            >
              {selected && <span className="size-2 rounded-full bg-primary" />}
            </span>
            <span className="min-w-0">
              <span className={cn('block text-sm', selected ? 'font-medium' : 'font-normal')}>
                {t(option.labelKey)}
              </span>
              {address ? (
                <span className="mt-0.5 block truncate font-mono text-xs" title={address}>
                  {formatSortAddress(address)}
                </span>
              ) : null}
            </span>
          </button>
        )
      })}
    </div>
  )
}
