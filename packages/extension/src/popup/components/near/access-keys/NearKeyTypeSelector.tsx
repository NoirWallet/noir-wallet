import { cn } from '@/lib/utils'
import { useTranslation } from '@/i18n'
import type { nearAccessKeyMessages } from '@/i18n/messages/near-access-key'
import type { NearAccessKeyScheme, NearKeyTypeOption } from './types'

const SCHEME_ORDER = ['ed25519', 'ml-dsa-65'] as const satisfies readonly NearAccessKeyScheme[]

const SCHEME_LABEL = {
  ed25519: 'schemeEd25519Recommended',
  'ml-dsa-65': 'schemeMlDsa65'
} as const satisfies Record<NearAccessKeyScheme, keyof typeof nearAccessKeyMessages>

const SCHEME_BODY = {
  ed25519: 'schemeEd25519Body',
  'ml-dsa-65': 'schemeMlDsaBody'
} as const satisfies Record<NearAccessKeyScheme, keyof typeof nearAccessKeyMessages>

export function NearKeyTypeSelector({
  value = 'ed25519',
  onChange,
  options,
  disabled = false
}: {
  readonly value?: NearAccessKeyScheme
  readonly onChange: (scheme: NearAccessKeyScheme) => void
  readonly options: readonly NearKeyTypeOption[]
  readonly disabled?: boolean
}) {
  const { t } = useTranslation()
  const ordered = SCHEME_ORDER.flatMap(scheme => {
    const option = options.find(item => item.scheme === scheme)
    return option ? [option] : []
  })
  return (
    <div role="radiogroup" aria-label={t('nearAccessKey.keyType')} className="grid gap-2.5">
      {ordered.map(option => {
        const selected = value === option.scheme
        return (
          <button
            key={option.scheme}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(option.scheme)}
            className={cn(
              'flex w-full items-center gap-3 rounded-xl border bg-white/[0.06] px-3 py-3 text-left',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              'disabled:cursor-not-allowed disabled:opacity-50',
              selected ? 'border-primary' : 'border-transparent'
            )}
          >
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  'block text-base text-foreground',
                  selected ? 'font-semibold' : 'font-medium'
                )}
              >
                {t(`nearAccessKey.${SCHEME_LABEL[option.scheme]}`)}
              </span>
              <span className="mt-1 block text-sm text-foreground/85">
                {t(`nearAccessKey.${SCHEME_BODY[option.scheme]}`)}
              </span>
            </span>
            <span
              aria-hidden="true"
              className={cn(
                'size-4 shrink-0 rounded-full',
                selected ? 'bg-primary' : 'border border-white/40'
              )}
            />
          </button>
        )
      })}
    </div>
  )
}
