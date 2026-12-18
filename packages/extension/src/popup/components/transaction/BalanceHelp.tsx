import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

export function BalanceHelp({ kind }: { kind: 'available' | 'pending' }) {
  const { t } = useTranslation()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t(
            kind === 'available' ? 'transaction.aboutAvailable' : 'transaction.aboutPending'
          )}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Icon icon="lucide:circle-help" className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-64 p-3 text-xs leading-5">
        {t(kind === 'available' ? 'transaction.availableHelp' : 'transaction.pendingHelp')}
      </PopoverContent>
    </Popover>
  )
}
