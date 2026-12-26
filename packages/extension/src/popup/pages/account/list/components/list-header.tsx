import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'

export function ListHeader({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <header className="relative flex h-14 shrink-0 items-center justify-center px-4">
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={onClose}
        className="wallet-interactive absolute left-4 flex size-6 items-center justify-center rounded-md text-foreground hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
      >
        <Icon icon="lucide:x" width={20} height={20} />
      </button>
      <h1 className="text-lg font-medium leading-[23px]">{t('portfolio.accounts')}</h1>
    </header>
  )
}
