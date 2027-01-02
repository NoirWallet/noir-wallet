import { useTranslation } from '@/i18n'
import { Switch } from '../ui/switch'

export function ShieldedBalanceSwitch({
  checked,
  disabled,
  onChange
}: {
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onChange: (shared: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-card/35 px-3 py-2.5 text-left text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:opacity-50"
    >
      <span>{t('dapp.shareShieldedBalance')}</span>
      <Switch checked={checked} size="sm" />
    </button>
  )
}
