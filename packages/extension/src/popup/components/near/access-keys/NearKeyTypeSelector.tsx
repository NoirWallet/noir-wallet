import { cn } from '@/lib/utils'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import type { NearAccessKeyScheme, NearKeyAddSource, NearKeyTypeOption } from './types'

const SCHEME_LABEL = {
  ed25519: 'schemeEd25519',
  'ml-dsa-65': 'schemeMlDsa65'
} as const satisfies Record<NearAccessKeyScheme, keyof typeof nearAccessKeyMessages>

const SOURCE_LABEL = {
  'wallet-seed': 'sourceWalletPhrase',
  'new-mnemonic': 'sourceNewPhrase'
} as const satisfies Record<NearKeyAddSource, keyof typeof nearAccessKeyMessages>

export function NearKeyTypeSelector({
  value = 'ml-dsa-65',
  onChange,
  options,
  disabled = false
}: {
  readonly value?: NearAccessKeyScheme
  readonly onChange: (scheme: NearAccessKeyScheme) => void
  readonly options: readonly NearKeyTypeOption[]
  readonly disabled?: boolean
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <div role="radiogroup" aria-label={t('keyType')} className="grid gap-3">
      {options.map(option => {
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
              {selected ? <span className="size-2 rounded-full bg-primary" /> : null}
            </span>
            <span className="min-w-0">
              <span className={cn('block text-sm', selected ? 'font-medium' : 'font-normal')}>
                {t(SCHEME_LABEL[option.scheme])}
              </span>
              <span className="mt-0.5 block text-xs text-muted">
                {t(SOURCE_LABEL[option.source])}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
