import { useTranslation } from '@/i18n'
import { Input } from '@/popup/components/ui/input'

export function WalletNameField({
  displayName,
  onChange
}: {
  readonly displayName: string
  readonly onChange: (value: string) => void
}) {
  const { t } = useTranslation()

  return (
    <div>
      <label htmlFor="private-key-wallet-name" className="mb-2 block text-sm text-muted">
        {t('account.walletName')}
      </label>
      <Input
        id="private-key-wallet-name"
        value={displayName}
        maxLength={128}
        onChange={event => onChange(event.target.value)}
        className="h-[46px] rounded-xl"
      />
    </div>
  )
}
