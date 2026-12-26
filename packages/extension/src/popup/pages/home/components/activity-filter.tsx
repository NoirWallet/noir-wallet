import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'

export function ActivityFilter({
  label,
  onClear
}: {
  readonly label: string
  readonly onClear: () => void
}) {
  const { t } = useTranslation()

  return (
    <div className="flex min-h-10 items-center justify-between gap-2 border-b border-border px-5 py-2">
      <span className="min-w-0 truncate text-sm text-wallet-secondary">{label}</span>
      <button
        type="button"
        aria-label={t('activity.clearAsset')}
        title={t('activity.clearFilter')}
        onClick={onClear}
        className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
      >
        <Icon icon="lucide:x" width={15} height={15} />
      </button>
    </div>
  )
}
