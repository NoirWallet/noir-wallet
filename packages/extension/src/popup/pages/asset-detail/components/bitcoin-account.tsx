import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { BitcoinAccountTypeSelector } from '@/popup/components/bitcoin/BitcoinAccountTypeSelector'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'

export function BitcoinAccount({
  addressType,
  hardware,
  switching,
  error,
  onOpenAddresses,
  onChange
}: {
  readonly addressType: BitcoinSupportedAddressType
  readonly hardware: boolean
  readonly switching: boolean
  readonly error: string | null
  readonly onOpenAddresses: () => void
  readonly onChange: (addressType: BitcoinSupportedAddressType) => void
}) {
  const { t } = useTranslation()
  return (
    <section className="border-t border-border py-4" aria-label={t('portfolio.bitcoinAccount')}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">{t('portfolio.bitcoinAccount')}</h2>
        </div>
        <button
          type="button"
          onClick={onOpenAddresses}
          className="shrink-0 text-xs font-medium text-primary hover:underline"
        >
          {t('account.addresses')}
        </button>
      </div>
      <BitcoinAccountTypeSelector
        value={addressType}
        hardware={hardware}
        className={cn('mt-3', switching && 'pointer-events-none opacity-60')}
        onChange={onChange}
      />
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
    </section>
  )
}
