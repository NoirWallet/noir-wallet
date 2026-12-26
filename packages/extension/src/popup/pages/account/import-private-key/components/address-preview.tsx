import { useTranslation } from '@/i18n'
import type { PrivateKeyAddressPreview } from '@/services/wallet/private-key-preview'
import { familyPresentation } from '../utils/families'
import { preferredPreviewAddress } from '../utils/preview'

export function AddressPreview({
  preview,
  onChangeFamily
}: {
  readonly preview: PrivateKeyAddressPreview
  readonly onChangeFamily: () => void
}) {
  const { t } = useTranslation()
  const presentation = familyPresentation(preview.chainFamily)

  return (
    <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted">
          {t('portfolio.addressPreview', { name: presentation?.label ?? '' })}
        </p>
        <button type="button" onClick={onChangeFamily} className="text-sm font-medium text-primary">
          {t('account.change')}
        </button>
      </div>
      <p className="mt-2 break-all font-mono text-sm leading-5">
        {preferredPreviewAddress(preview)}
      </p>
      <p className="mt-2 text-xs text-muted">
        {preview.chainFamily === 'eip155'
          ? t('account.evmAvailability', { count: preview.addresses.length })
          : preview.chainFamily === 'bip122'
            ? t('account.bitcoinFormats', { count: preview.addresses.length - 1 })
            : t('account.activeNetwork', { network: presentation?.label ?? '' })}
      </p>
    </div>
  )
}
