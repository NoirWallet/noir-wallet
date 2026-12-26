import { useTranslation } from '@/i18n'
import { BITCOIN_TYPES, type BitcoinAddressType } from '../utils/networks'

export function BitcoinTypePicker({
  value,
  onChange
}: {
  readonly value: BitcoinAddressType
  readonly onChange: (type: BitcoinAddressType) => void
}) {
  const { t } = useTranslation()
  return (
    <div>
      <p className="mb-2 text-sm text-muted">{t('account.addressType')}</p>
      <div className="grid grid-cols-2 gap-2">
        {BITCOIN_TYPES.map(([type, label]) => (
          <button
            key={type}
            type="button"
            onClick={() => onChange(type)}
            className={`rounded-xl border px-3 py-2.5 text-sm ${
              value === type ? 'border-primary/70 bg-primary/10' : 'border-border bg-card'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}
