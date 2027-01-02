import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'

export function V1NetworkGuide({ onAddNetworks }: { readonly onAddNetworks: () => void }) {
  const { t } = useTranslation()

  return (
    <div className="mt-auto pt-5">
      <button
        type="button"
        onClick={onAddNetworks}
        className="wallet-interactive mx-4 mb-6 flex min-h-[73px] w-[calc(100%-2rem)] flex-col justify-center rounded-lg border border-border bg-wallet-surface px-3 text-left hover:bg-accent active:bg-wallet-selected focus-visible:outline-2 focus-visible:outline-primary"
      >
        <span className="flex w-full items-center justify-between gap-2">
          <span className="text-base font-medium">{t('portfolio.addNetworks')}</span>
          <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary">
            {t('portfolio.addNow')} <Icon icon="lucide:chevron-right" width={14} height={14} />
          </span>
        </span>
        <span className="mt-1 text-xs text-muted">{t('portfolio.moreNetworks')}</span>
      </button>
    </div>
  )
}
